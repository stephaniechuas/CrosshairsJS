import { defineConfig } from 'vitepress';
import { withMermaid } from 'vitepress-plugin-mermaid';

// GitHub Pages serves a project site under /<repo>/. The Pages workflow passes the real path in DOCS_BASE.
const base = process.env.DOCS_BASE ?? '/CrosshairsJS/';
const repo = 'https://github.com/stephaniechuas/CrosshairsJS';

export default withMermaid(defineConfig({
	title: 'CrosshairsJS',
	description: 'Find which micro-frontend changed shared browser state and broke another one.',
	base,
	cleanUrls: true,
	lastUpdated: false,
	mermaid: {
		startOnLoad: false,
		theme: 'base',
		// ELK draws orthogonal edges and keeps subgraphs tidy. The theme registers it in the browser.
		layout: 'elk',
		elk: {
			mergeEdges: false,
			nodePlacementStrategy: 'BRANDES_KOEPF',
		},
		themeVariables: {
			fontFamily: 'Inter, ui-sans-serif, system-ui, sans-serif',
			fontSize: '13px',
			primaryColor: '#eeedfd',
			primaryTextColor: '#1f2937',
			primaryBorderColor: '#c7c4ef',
			lineColor: '#5f6368',
			secondaryColor: '#f1f3f4',
			tertiaryColor: '#ffffff',
			clusterBkg: '#f1f3f4',
			clusterBorder: '#dadce0',
			edgeLabelBackground: '#ffffff',
		},
		// Mermaid measures labels with these styles, so padding and weight here don't clip text.
		themeCSS: `
			.node rect, .node polygon { rx: 10px; ry: 10px; }
			.cluster rect { rx: 14px; ry: 14px; }
			.nodeLabel { font-weight: 600; }
			.cluster-label .nodeLabel { font-weight: 500; font-size: 12px; color: var(--mc-muted, #5f6368); }
			.edgeLabel { background: transparent !important; }
			.edgeLabel p, span.edgeLabel { display: inline-block; padding: 1px 8px; border: 1px solid var(--mc-border, #dadce0); border-radius: 999px; background: var(--mc-pill, #ffffff); font-size: 11px; font-weight: 500; color: var(--mc-text, #3c4043); }
			.labelBkg { background: transparent !important; }
		`,
		flowchart: {
			htmlLabels: true,
			padding: 12,
		},
	},
	markdown: {
		// Wrap each Mermaid diagram in a card with a Diagram and Code toggle. The plugin renders the inner fence.
		config(md) {
			const renderFence = md.renderer.rules.fence!;
			md.renderer.rules.fence = (tokens, idx, options, env, self) => {
				const html = renderFence(tokens, idx, options, env, self);
				const token = tokens[idx];
				if (token.info.trim() !== 'mermaid') return html;
				return `<MermaidCard code="${encodeURIComponent(token.content)}">${html}</MermaidCard>`;
			};
		},
	},
	themeConfig: {
		nav: [
			{ text: 'Developers', link: '/guide/add-to-your-app' },
			{ text: 'Tech leads', link: '/adopt/evaluate' },
			{ text: 'Examples', link: '/examples' },
			{ text: 'Reference', link: '/reference/cli' },
			{ text: '0.5.0', link: `${repo}/blob/main/CHANGELOG.md` },
		],
		sidebar: [
			{ text: 'Start here', items: [
				{ text: 'Journeys', link: '/journeys' },
				{ text: 'Trace a crash in the sandbox', link: '/tutorial/trace-a-crash' },
				{ text: 'Example output', link: '/examples' },
			] },
			{ text: 'For developers', items: [
				{ text: 'Add CrosshairsJS to your app', link: '/guide/add-to-your-app' },
				{ text: 'Find the cause of a crash', link: '/guide/debug-a-crash' },
				{ text: 'Check your remote\'s health and permissions', link: '/guide/check-remote-health' },
				{ text: 'Gate a build in CI', link: '/guide/gate-a-build-in-ci' },
				{ text: 'Collect evidence from SIT and UAT', link: '/guide/collect-from-sit-and-uat' },
				{ text: 'Give a coding agent the evidence', link: '/guide/give-an-agent-the-evidence' },
				{ text: 'Extend CrosshairsJS', link: '/guide/extend-crosshairs' },
			] },
			{ text: 'For tech leads', items: [
				{ text: 'Decide whether to adopt it', link: '/adopt/evaluate' },
				{ text: 'Roll it out across teams', link: '/adopt/roll-out' },
				{ text: 'Govern shared state across teams', link: '/adopt/govern' },
			] },
			{ text: 'How it works', items: [
				{ text: 'Attribution and causality', link: '/concepts/attribution-and-causality' },
				{ text: 'Registries and extension points', link: '/concepts/registries' },
			] },
			{ text: 'Reference', items: [
				{ text: 'Runtime', link: '/reference/runtime' },
				{ text: 'Build plugin', link: '/reference/build-plugin' },
				{ text: 'React adapter', link: '/reference/react-adapter' },
				{ text: 'Angular adapter', link: '/reference/angular-adapter' },
				{ text: 'Manifest', link: '/reference/manifest' },
				{ text: 'Rules', link: '/reference/rules' },
				{ text: 'Finding artifacts', link: '/reference/artifacts' },
				{ text: 'CLI', link: '/reference/cli' },
				{ text: 'Dev middleware', link: '/reference/dev-middleware' },
				{ text: 'Playwright fixture', link: '/reference/playwright' },
				{ text: 'Defaults and limits', link: '/reference/defaults-and-limits' },
			] },
		],
		socialLinks: [{ icon: 'github', link: repo }],
		search: { provider: 'local' },
		footer: { message: 'CrosshairsJS 0.5.0. Instrumentation for dev, SIT, and UAT builds only.' },
	},
}));
