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
		themeVariables: {
			fontFamily: 'Inter, ui-sans-serif, system-ui, sans-serif',
			fontSize: '16px',
			primaryColor: '#eef4ff',
			primaryTextColor: '#182230',
			primaryBorderColor: '#8496b0',
			lineColor: '#64748b',
			secondaryColor: '#f1f5f9',
			tertiaryColor: '#ffffff',
			clusterBkg: '#f8fafc',
			clusterBorder: '#cbd5e1',
			edgeLabelBackground: '#ffffff',
		},
		flowchart: {
			htmlLabels: true,
			curve: 'basis',
			nodeSpacing: 48,
			rankSpacing: 72,
			padding: 14,
		},
	},
	themeConfig: {
		nav: [
			{ text: 'Developers', link: '/guide/add-to-your-app' },
			{ text: 'Tech leads', link: '/adopt/evaluate' },
			{ text: 'Examples', link: '/examples' },
			{ text: 'Reference', link: '/reference/cli' },
			{ text: '0.5.0', link: `${repo}/blob/release-0.5.0/CHANGELOG.md` },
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
				{ text: 'Manifest', link: '/reference/manifest' },
				{ text: 'Rules', link: '/reference/rules' },
				{ text: 'Finding artifacts', link: '/reference/artifacts' },
				{ text: 'CLI', link: '/reference/cli' },
				{ text: 'Dev middleware', link: '/reference/dev-middleware' },
			] },
		],
		socialLinks: [{ icon: 'github', link: repo }],
		search: { provider: 'local' },
		footer: { message: 'CrosshairsJS 0.5.0. Instrumentation for dev, SIT, and UAT builds only.' },
	},
}));
