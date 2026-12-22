import DefaultTheme from 'vitepress/theme';
import type { Theme } from 'vitepress';
import MermaidCard from './MermaidCard.vue';
import './custom.css';

// Colours for dark mode. The Mermaid plugin switches to Mermaid's own dark theme, which ignores the site's
// theme variables, so the theme keeps 'base' and swaps in these instead.
const darkThemeVariables = {
	primaryColor: '#2b2a40',
	primaryTextColor: '#e8eaed',
	primaryBorderColor: '#4a4770',
	lineColor: '#9aa0a6',
	secondaryColor: '#26282b',
	tertiaryColor: '#1f2023',
	clusterBkg: '#26282b',
	clusterBorder: '#3c4043',
	edgeLabelBackground: '#1f2023',
};

// Register the ELK layout and the dark colours before diagrams render. The Mermaid plugin re-renders when an
// attribute on <html> changes, so a diagram that rendered before this ran gets drawn again.
async function setUpMermaid(): Promise<void> {
	const [{ default: mermaid }, { default: elkLayouts }] = await Promise.all([
		import('mermaid'),
		import('@mermaid-js/layout-elk'),
	]);
	mermaid.registerLayoutLoaders(elkLayouts);

	const initialize = mermaid.initialize.bind(mermaid);
	mermaid.initialize = (config) => {
		if (config.theme !== 'dark') return initialize(config);
		initialize({
			...config,
			theme: 'base',
			darkMode: true,
			themeVariables: { ...config.themeVariables, ...darkThemeVariables },
		});
	};

	document.documentElement.setAttribute('data-mermaid-ready', '');
}

export default {
	...DefaultTheme,
	enhanceApp(ctx) {
		DefaultTheme.enhanceApp?.(ctx);
		ctx.app.component('MermaidCard', MermaidCard);
		if (typeof window !== 'undefined') void setUpMermaid();
	},
} satisfies Theme;
