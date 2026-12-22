<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';

const props = defineProps<{ code: string }>();

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 3;
const ZOOM_FACTOR = 1.25;

const source = computed(() => decodeURIComponent(props.code).trimEnd());
const card = ref<HTMLElement>();
const body = ref<HTMLElement>();
const view = ref<'diagram' | 'code'>('diagram');
const scale = ref(1);
const copied = ref(false);
const isFullscreen = ref(false);
const canFullscreen = ref(false);

let base = { x: 0, y: 0, width: 0, height: 0 };
let currentSvg: SVGSVGElement | null = null;
let drag: { id: number; x: number; y: number; viewX: number; viewY: number; perPxX: number; perPxY: number } | undefined;
let observer: MutationObserver | undefined;

function svg(): SVGSVGElement | null {
	return body.value?.querySelector('svg') ?? null;
}

// The plugin replaces the SVG when the theme changes. Start again at 100% on each new SVG.
function attach(): void {
	const el = svg();
	if (!el || el === currentSvg) return;
	currentSvg = el;
	const box = el.viewBox.baseVal;
	if (!box || box.width <= 0) return;
	base = { x: box.x, y: box.y, width: box.width, height: box.height };
	scale.value = 1;
}

function setZoom(next: number): void {
	const el = svg();
	if (!el || base.width <= 0) return;
	scale.value = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
	const width = base.width / scale.value;
	const height = base.height / scale.value;
	const x = base.x + (base.width - width) / 2;
	const y = base.y + (base.height - height) / 2;
	el.setAttribute('viewBox', `${x} ${y} ${width} ${height}`);
}

function onPointerDown(event: PointerEvent): void {
	const el = svg();
	if (!el || scale.value <= 1 || event.button !== 0) return;
	const box = el.viewBox.baseVal;
	const bounds = el.getBoundingClientRect();
	drag = {
		id: event.pointerId,
		x: event.clientX,
		y: event.clientY,
		viewX: box.x,
		viewY: box.y,
		perPxX: box.width / bounds.width,
		perPxY: box.height / bounds.height,
	};
	el.setPointerCapture(event.pointerId);
}

function onPointerMove(event: PointerEvent): void {
	const el = svg();
	if (!el || !drag || drag.id !== event.pointerId) return;
	const box = el.viewBox.baseVal;
	const x = drag.viewX - (event.clientX - drag.x) * drag.perPxX;
	const y = drag.viewY - (event.clientY - drag.y) * drag.perPxY;
	el.setAttribute('viewBox', `${x} ${y} ${box.width} ${box.height}`);
}

function onPointerUp(event: PointerEvent): void {
	if (drag?.id === event.pointerId) drag = undefined;
}

async function toggleFullscreen(): Promise<void> {
	if (!card.value) return;
	if (document.fullscreenElement === card.value) await document.exitFullscreen();
	else await card.value.requestFullscreen();
}

function onFullscreenChange(): void {
	isFullscreen.value = document.fullscreenElement === card.value;
}

function download(): void {
	const el = svg();
	if (!el) return;
	const clone = el.cloneNode(true) as SVGSVGElement;
	clone.setAttribute('viewBox', `${base.x} ${base.y} ${base.width} ${base.height}`);
	const blob = new Blob([new XMLSerializer().serializeToString(clone)], { type: 'image/svg+xml' });
	const link = document.createElement('a');
	link.href = URL.createObjectURL(blob);
	link.download = 'diagram.svg';
	link.click();
	URL.revokeObjectURL(link.href);
}

async function copy(): Promise<void> {
	await navigator.clipboard.writeText(source.value);
	copied.value = true;
	setTimeout(() => (copied.value = false), 1500);
}

onMounted(() => {
	canFullscreen.value = typeof card.value?.requestFullscreen === 'function';
	observer = new MutationObserver(attach);
	if (body.value) observer.observe(body.value, { childList: true, subtree: true });
	attach();
	document.addEventListener('fullscreenchange', onFullscreenChange);
});

onBeforeUnmount(() => {
	observer?.disconnect();
	document.removeEventListener('fullscreenchange', onFullscreenChange);
});
</script>

<template>
	<div ref="card" class="mermaid-card" :class="{ 'is-fullscreen': isFullscreen }">
		<div class="mermaid-card-bar">
			<span class="mermaid-card-title">Mermaid</span>
			<div class="mermaid-card-actions">
				<div class="mermaid-card-toggle" role="group" aria-label="Show">
					<button type="button" :aria-pressed="view === 'diagram'" @click="view = 'diagram'">Diagram</button>
					<button type="button" :aria-pressed="view === 'code'" @click="view = 'code'">Code</button>
				</div>
				<template v-if="view === 'diagram'">
					<button type="button" class="mermaid-card-icon" title="Zoom out" aria-label="Zoom out" :disabled="scale <= MIN_ZOOM" @click="setZoom(scale / ZOOM_FACTOR)">
						<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M8 11h6M16.5 16.5L21 21" /></svg>
					</button>
					<button v-if="scale !== 1" type="button" class="mermaid-card-zoom" title="Reset zoom" @click="setZoom(1)">{{ Math.round(scale * 100) }}%</button>
					<button type="button" class="mermaid-card-icon" title="Zoom in" aria-label="Zoom in" :disabled="scale >= MAX_ZOOM" @click="setZoom(scale * ZOOM_FACTOR)">
						<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="M8 11h6M11 8v6M16.5 16.5L21 21" /></svg>
					</button>
				</template>
				<button v-if="canFullscreen" type="button" class="mermaid-card-icon" :title="isFullscreen ? 'Exit full screen' : 'Full screen'" :aria-label="isFullscreen ? 'Exit full screen' : 'Full screen'" @click="toggleFullscreen">
					<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 3H5a2 2 0 0 0-2 2v3M21 8V5a2 2 0 0 0-2-2h-3M16 21h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" /></svg>
				</button>
				<button type="button" class="mermaid-card-icon" title="Download SVG" aria-label="Download SVG" @click="download">
					<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="9" /><path d="M12 7.5v8M8.5 12.5L12 16l3.5-3.5" /></svg>
				</button>
				<button type="button" class="mermaid-card-icon" :title="copied ? 'Copied' : 'Copy code'" :aria-label="copied ? 'Copied' : 'Copy code'" @click="copy">
					<svg v-if="!copied" viewBox="0 0 24 24" aria-hidden="true"><rect x="8" y="8" width="12" height="13" rx="2" /><path d="M16 8V5a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h2" /></svg>
					<svg v-else viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>
				</button>
			</div>
		</div>
		<div
			v-show="view === 'diagram'"
			ref="body"
			class="mermaid-card-body"
			:class="{ 'is-zoomed': scale > 1 }"
			@pointerdown="onPointerDown"
			@pointermove="onPointerMove"
			@pointerup="onPointerUp"
			@pointercancel="onPointerUp"
		>
			<slot />
		</div>
		<pre v-show="view === 'code'" class="mermaid-card-code"><code>{{ source }}</code></pre>
	</div>
</template>
