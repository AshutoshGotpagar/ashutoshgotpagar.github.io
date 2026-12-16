// @ts-check

import mdx from '@astrojs/mdx';
import sitemap from '@astrojs/sitemap';
import { defineConfig, fontProviders } from 'astro/config';
import writer from './src/writer/integration';

// https://astro.build/config
export default defineConfig({
	site: 'https://ashutoshgotpagar.github.io',
	// writer() adds the /write page in `bun run dev` only; it is not part of the built site.
	integrations: [mdx(), sitemap(), writer()],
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
