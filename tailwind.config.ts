import type { Config } from 'tailwindcss'
import tailwindcssAnimate from 'tailwindcss-animate'

export default {
  darkMode: ['class'],
  content: [
    './src/pages/**/*.{js,ts,jsx,tsx,mdx}',
    './src/components/**/*.{js,ts,jsx,tsx,mdx}',
    './src/{control,search,views}/**/*.{ts,tsx}',
    './src/app/**/*.{js,ts,jsx,tsx,mdx}'
  ],
  theme: {
    extend: {
      colors: {
        primary: '#19273A',
        'primary-foreground': '#FFFFFF',
        primaryAccent: '#EEF2F5',
        brand: '#224FC4',
        background: {
          DEFAULT: '#F5F7F9',
          secondary: '#FFFFFF'
        },
        secondary: '#19273A',
        foreground: '#19273A',
        card: '#FFFFFF',
        input: '#C4D0DB',
        ring: '#4F83F1',
        border: 'rgba(var(--color-border-default))',
        accent: '#EDF2FF',
        'accent-foreground': '#19273A',
        muted: '#546579',
        destructive: '#A83339',
        'destructive-foreground': '#FFFFFF',
        positive: '#196648'
      },
      fontFamily: {
        geist: 'var(--font-geist-sans)',
        dmmono: 'var(--font-dm-mono)'
      },
      borderRadius: {
        xl: '10px'
      }
    }
  },
  plugins: [tailwindcssAnimate]
} satisfies Config
