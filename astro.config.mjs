// @ts-check

import mdx from '@astrojs/mdx';
import sitemap from '@astrojs/sitemap';
import { defineConfig, fontProviders } from 'astro/config';
import { hiddenPages } from './src/lib/hidden-pages';
import writer from './src/writer/integration';

const site = 'https://ashutoshgotpagar.github.io';
// Unlisted and taken-down posts stay out of the sitemap (ASH-79).
const hidden = hiddenPages(new URL('.', import.meta.url), site);

// https://astro.build/config
export default defineConfig({
	site,
	// writer() adds the /write page in `bun run dev` only; it is not part of the built site.
	integrations: [mdx(), sitemap({ filter: (page) => !hidden.has(page) }), writer()],
	// Astro's dev toolbar floats over the bottom of /write and the preview, covering text.
	devToolbar: { enabled: false },
	fonts: [
		{
			provider: fontProviders.local(),
			name: 'Atkinson',
			cssVariable: '--font-atkinson',
			fallbacks: ['sans-serif'],
			options: {
				variants: [
					{
						src: ['./src/assets/fonts/atkinson-regular.woff'],
						weight: 400,
						style: 'normal',
						display: 'swap',
					},
					{
						src: ['./src/assets/fonts/atkinson-bold.woff'],
						weight: 700,
						style: 'normal',
						display: 'swap',
					},
				],
			},
		},
	],
});
