import adapter from '@sveltejs/adapter-static';
import { vitePreprocess } from '@sveltejs/vite-plugin-svelte';

/** @type {import('@sveltejs/kit').Config} */
const config = {
	preprocess: vitePreprocess(),
	kit: {
		adapter: adapter(),
		serviceWorker: {
			register: false
		},
		prerender: {
			handleHttpError: 'warn'
		},
    paths: {
      base: process.env.NODE_ENV === 'production' ? '/nth-mark' : '',
    },
    appDir: "app"
	}
};

export default config;