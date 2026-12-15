import type { Config } from 'tailwindcss';

const config: Config = {
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        background: 'var(--background)',
        foreground: 'var(--foreground)',
        // 製品の色。値は src/styles/globals.css の :root にだけ書く（ここは名前を付けるだけ）
        brand: {
          orange: 'var(--brand-orange)',
          'orange-ink': 'var(--brand-orange-ink)',
          aqua: 'var(--brand-aqua)',
          'aqua-ink': 'var(--brand-aqua-ink)',
          pink: 'var(--brand-pink)',
          'pink-ink': 'var(--brand-pink-ink)',
          green: 'var(--brand-green)',
          cream: 'var(--brand-cream)',
        },
      },
    },
  },
  plugins: [],
};
export default config;
