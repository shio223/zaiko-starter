import type { Config } from "tailwindcss";

/**
 * Tailwind CSS 3.4（Edge 83 互換用）
 * v4 の @layer / @property / oklch 依存を避ける
 */
const config: Config = {
  content: ["./src/**/*.{js,ts,jsx,tsx,mdx}"],
  theme: {
    extend: {},
  },
  plugins: [],
};

export default config;
