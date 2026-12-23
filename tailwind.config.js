/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: [
    "./index.html",
    "./src/**/*.{js,ts,jsx,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        navy: {
          DEFAULT: '#102A43',
          950: '#0A1C2E',
          900: '#102A43',
          800: '#1D3B58',
          700: '#243B53',
          600: '#334E68',
          50: '#F0F4F8',
        },
        brand: {
          navy: '#102A43',
          orange: '#F28C28',
          teal: '#159A9C',
          bg: '#F8FAFC',
          text: '#172B4D',
          muted: '#64748B',
          border: '#E2E8F0',
          success: '#16A34A',
          warning: '#D97706',
          error: '#DC2626',
        },
        sky: {
          500: '#0284C7',
          600: '#0369A1',
        },
        slate: {
          900: '#0F172A',
          850: '#131d35',
          800: '#1E293B',
          700: '#334155',
        }
      },
      fontFamily: {
        sans: ['"Inter"', '"Plus Jakarta Sans"', 'system-ui', '-apple-system', 'sans-serif'],
        display: ['"Plus Jakarta Sans"', '"Inter"', 'system-ui', 'sans-serif'],
        mono: ['"Space Grotesk"', 'ui-monospace', 'SFMono-Regular', 'monospace'],
      }
    },
  },
  plugins: [],
}
