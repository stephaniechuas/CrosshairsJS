import DefaultTheme from 'vitepress/theme';
import './custom.css';

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
const ZOOM_FACTOR = 1.25;
const SVG_NAMESPACE = 'http://www.w3.org/2000/svg';

function createFullscreenIcon(): SVGSVGElement {
	const svg = document.createElementNS(SVG_NAMESPACE, 'svg');
	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('width', '1em');
	svg.setAttribute('height', '1em');
	svg.setAttribute('fill', 'none');
	svg.setAttribute('aria-hidden', 'true');
	svg.setAttribute('focusable', 'false');

	const paths = [
		'M8 2H4C2.89543 2 2 2.89543 2 4V8',
		'M22 8L22 4C22 2.89543 21.1046 2 20 2H16',
		'M16 22L20 22C21.1046 22 22 21.1046 22 20L22 16',
		'M8 22L4 22C2.89543 22 2 21.1046 2 20V16',
	];
	const group = document.createElementNS(SVG_NAMESPACE, 'g');

	for (const pathData of paths) {
		const path = document.createElementNS(SVG_NAMESPACE, 'path');
		path.setAttribute('d', pathData);
		path.setAttribute('stroke', 'currentColor');
		path.setAttribute('stroke-width', '1.5');
		path.setAttribute('stroke-linecap', 'round');
		group.append(path);
	}

	svg.append(group);
	return svg;
}

function installDiagramControls(): void {
	document.querySelectorAll<HTMLElement>('.vp-doc .mermaid').forEach((diagram) => {
		if (diagram.querySelector('.mermaid-controls')) return;

		const svg = diagram.querySelector<SVGSVGElement>('svg');
		if (!svg) return;

		const initialViewBox = svg.viewBox.baseVal;
		if (initialViewBox.width <= 0 || initialViewBox.height <= 0) return;

		const base = {
			x: initialViewBox.x,
			y: initialViewBox.y,
			width: initialViewBox.width,
			height: initialViewBox.height,
		};
		let scale = 1;
		let viewBox = { ...base };
		let drag: {
			pointerId: number;
			x: number;
			y: number;
			viewX: number;
			viewY: number;
			unitsPerPixelX: number;
			unitsPerPixelY: number;
		} | undefined;

		const toolbar = document.createElement('div');
		toolbar.className = 'mermaid-controls';
		toolbar.setAttribute('role', 'toolbar');
		toolbar.setAttribute('aria-label', 'Diagram controls');

		const zoomLevel = document.createElement('button');
		zoomLevel.type = 'button';
		zoomLevel.className = 'mermaid-zoom-level';
		zoomLevel.setAttribute('aria-label', 'Reset zoom to 100%');
		zoomLevel.title = 'Reset zoom to 100%';

		const zoomOut = document.createElement('button');
		zoomOut.type = 'button';
		zoomOut.textContent = '-';
		zoomOut.setAttribute('aria-label', 'Zoom out');
		zoomOut.title = 'Zoom out';

		const zoomIn = document.createElement('button');
		zoomIn.type = 'button';
		zoomIn.textContent = '+';
		zoomIn.setAttribute('aria-label', 'Zoom in');
		zoomIn.title = 'Zoom in';

		const fullscreen = document.createElement('button');
		fullscreen.type = 'button';
		fullscreen.className = 'mermaid-fullscreen-button';
		fullscreen.append(createFullscreenIcon());
		fullscreen.setAttribute('aria-label', 'Toggle fullscreen');
		fullscreen.title = 'Full screen';
		fullscreen.disabled = typeof diagram.requestFullscreen !== 'function';

		const status = document.createElement('span');
		status.className = 'mermaid-controls-status';
		status.setAttribute('role', 'status');
		status.setAttribute('aria-live', 'polite');
		if (fullscreen.disabled) {
			status.textContent = 'Fullscreen is not supported by this browser.';
			status.classList.add('is-visible');
		}

		const applyViewBox = (): void => {
			svg.setAttribute('viewBox', `${viewBox.x} ${viewBox.y} ${viewBox.width} ${viewBox.height}`);
		};

		const updateZoom = (nextScale: number): void => {
			scale = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, nextScale));
			viewBox.width = base.width / scale;
			viewBox.height = base.height / scale;
			viewBox.x = base.x + (base.width - viewBox.width) / 2;
			viewBox.y = base.y + (base.height - viewBox.height) / 2;
			applyViewBox();
			zoomLevel.textContent = `${Math.round(scale * 100)}%`;
			zoomOut.disabled = scale <= MIN_ZOOM;
			zoomIn.disabled = scale >= MAX_ZOOM;
			zoomLevel.disabled = scale === 1;
			diagram.classList.toggle('is-zoomed', scale > 1);
		};

		zoomOut.addEventListener('click', () => updateZoom(scale / ZOOM_FACTOR));
		zoomLevel.addEventListener('click', () => updateZoom(1));
		zoomIn.addEventListener('click', () => updateZoom(scale * ZOOM_FACTOR));

		fullscreen.addEventListener('click', async () => {
			try {
				if (document.fullscreenElement === diagram) {
					await document.exitFullscreen();
				} else {
					await diagram.requestFullscreen();
				}
			} catch {
				status.textContent = 'Fullscreen could not be opened. Check your browser permissions.';
				status.classList.add('is-visible');
			}
		});

		svg.addEventListener('pointerdown', (event) => {
			if (scale <= 1 || event.button !== 0) return;
			const bounds = svg.getBoundingClientRect();
			drag = {
				pointerId: event.pointerId,
				x: event.clientX,
				y: event.clientY,
				viewX: viewBox.x,
				viewY: viewBox.y,
				unitsPerPixelX: viewBox.width / bounds.width,
				unitsPerPixelY: viewBox.height / bounds.height,
			};
			svg.setPointerCapture(event.pointerId);
		});

		svg.addEventListener('pointermove', (event) => {
			if (!drag || drag.pointerId !== event.pointerId) return;
			viewBox.x = drag.viewX - (event.clientX - drag.x) * drag.unitsPerPixelX;
			viewBox.y = drag.viewY - (event.clientY - drag.y) * drag.unitsPerPixelY;
			applyViewBox();
		});

		const stopDragging = (event: PointerEvent): void => {
			if (drag?.pointerId === event.pointerId) drag = undefined;
		};
		svg.addEventListener('pointerup', stopDragging);
		svg.addEventListener('pointercancel', stopDragging);

		toolbar.append(zoomOut, zoomLevel, zoomIn, fullscreen, status);
		diagram.prepend(toolbar);
		updateZoom(1);
	});
}

export default {
	...DefaultTheme,
	enhanceApp() {
		if (typeof document === 'undefined') return;

		const observer = new MutationObserver(installDiagramControls);
		const observeDocument = (): void => {
			if (!document.body) return;
			observer.observe(document.body, { childList: true, subtree: true });
			installDiagramControls();
		};

		if (document.body) {
			observeDocument();
		} else {
			document.addEventListener('DOMContentLoaded', observeDocument, { once: true });
		}
	},
};
