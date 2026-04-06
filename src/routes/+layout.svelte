<script lang="ts">
	import { onMount } from 'svelte';
	import { dev } from '$app/environment';
	import './layout.css';

	let { children } = $props();

	// SEO Configuration
	const siteConfig = {
		title: 'Browser Markdown Editor and Viewer | NTH Markdown',
		description:
			'Flawlessly render markdown from ChatGPT and Other AI models. Supports Mermaid diagrams, math equations, and syntax highlighting. 100% private, offline & free.',
		siteName: 'NTH Markdown',
		locale: 'en_US',
		type: 'website',
		themeColor: '#161b22',
	};
</script>

<svelte:head>
	<!-- Primary Meta Tags -->
	<title>{siteConfig.title}</title>
	<meta name="title" content={siteConfig.title} />
	<meta name="description" content={siteConfig.description} />
	<meta name="author" content="nthung2112" />
	<meta name="robots" content="index, follow" />
	<meta name="language" content="English" />
	<meta name="revisit-after" content="7 days" />

	<!-- Security & Privacy -->
	<meta name="referrer" content="strict-origin-when-cross-origin" />
	<meta name="x-content-type-options" content="nosniff" />
	<meta name="x-frame-options" content="SAMEORIGIN" />
	<meta name="permissions-policy" content="interest-cohort=()" />

	<!-- Favicon -->
	<link rel="icon" href="/favicon.svg" type="image/svg+xml" />
	<link rel="apple-touch-icon" href="./logo.webp" />
	<link rel="manifest" href="./manifest.json" />

	<!-- Theme Color -->
	<meta name="theme-color" content={siteConfig.themeColor} />
	<meta name="msapplication-TileColor" content={siteConfig.themeColor} />
	<meta name="msapplication-navbutton-color" content={siteConfig.themeColor} />
	<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />
	<meta name="apple-mobile-web-app-capable" content="yes" />
	<meta name="mobile-web-app-capable" content="yes" />

	<!-- Resource Hints for Performance -->
	<link rel="dns-prefetch" href="https://fonts.googleapis.com" />
	<link rel="dns-prefetch" href="https://fonts.gstatic.com" />
	<link rel="preconnect" href="https://fonts.googleapis.com" />
	<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="anonymous" />
	<link rel="preload" href="./logo.webp" as="image" type="image/webp" />

	<!-- Google Fonts - Non-render-blocking -->
	{@html `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap" media="print" onload="this.media='all'">`}
	<noscript>
		<link
			rel="stylesheet"
			href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap"
		/>
	</noscript>
</svelte:head>

<main>
	{@render children()}
</main>
