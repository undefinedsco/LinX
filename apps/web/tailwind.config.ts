import type { Config } from "tailwindcss";

const config: Config = {
  darkMode: ["class"],
  content: [
    "./index.html",
    "./src/**/*.{ts,tsx}",
  ],
  theme: {
    extend: {
      colors: {
        border: "hsl(var(--border))",
        input: "hsl(var(--input))",
        ring: "hsl(var(--ring))",
        background: "hsl(var(--background))",
        foreground: "hsl(var(--foreground))",
        primary: {
          DEFAULT: "hsl(var(--primary))",
          foreground: "hsl(var(--primary-foreground))"
        },
        secondary: {
          DEFAULT: "hsl(var(--secondary))",
          foreground: "hsl(var(--secondary-foreground))"
        },
        muted: {
          DEFAULT: "hsl(var(--muted))",
          foreground: "hsl(var(--muted-foreground))"
        },
        accent: {
          DEFAULT: "hsl(var(--accent))",
          foreground: "hsl(var(--accent-foreground))"
        },
        destructive: {
          DEFAULT: "hsl(var(--destructive))",
          foreground: "hsl(var(--destructive-foreground))"
        },
        lineage: {
          DEFAULT: "hsl(var(--lineage))",
          foreground: "hsl(var(--lineage-foreground))"
        },
        boundary: {
          DEFAULT: "hsl(var(--boundary))",
          foreground: "hsl(var(--boundary-foreground))"
        },
        success: {
          DEFAULT: "hsl(var(--success))",
          foreground: "hsl(var(--success-foreground))"
        },
        warning: {
          DEFAULT: "hsl(var(--warning))",
          foreground: "hsl(var(--warning-foreground))"
        },
        card: {
          DEFAULT: "hsl(var(--card))",
          foreground: "hsl(var(--card-foreground))"
        },
        // 布局灰阶 - 使用 CSS 变量支持暗色模式
        layout: {
          sidebar: "hsl(var(--layout-sidebar))",
          "list-header": "hsl(var(--layout-list-header))",
          "list-hover": "hsl(var(--layout-list-hover))",
          "list-item": "hsl(var(--layout-list-item))",
          "list-selected": "hsl(var(--layout-list-selected))",
          content: "hsl(var(--layout-content))"
        },
        seal: {
          DEFAULT: "hsl(var(--seal))",
          foreground: "hsl(var(--seal-foreground))"
        },
        popover: {
          DEFAULT: "hsl(var(--popover))",
          foreground: "hsl(var(--popover-foreground))"
        }
      },
      width: {
        "compact-modal": "280px"
      },
      height: {
        "compact-modal": "400px"
      },
      borderRadius: {
        none: "0",
        xs: "var(--radius-xs)",
        sm: "var(--radius-sm)",
        md: "var(--radius-md)",
        lg: "var(--radius-lg)",
        xl: "var(--radius-xl)",
        "2xl": "var(--radius-2xl)",
        "3xl": "var(--radius-3xl)",
        full: "9999px"
      },
      keyframes: {
        "accordion-down": {
          from: { height: "0" },
          to: { height: "var(--radix-accordion-content-height)" }
        },
        "accordion-up": {
          from: { height: "var(--radix-accordion-content-height)" },
          to: { height: "0" }
        },
        "fade-in": {
          from: { opacity: "0" },
          to: { opacity: "1" }
        },
        "zoom-in": {
          from: { opacity: "0", transform: "scale(0.95)" },
          to: { opacity: "1", transform: "scale(1)" }
        },
        "slide-in-up": {
          from: { opacity: "0", transform: "translateY(10px)" },
          to: { opacity: "1", transform: "translateY(0)" }
        },
        "decision-stamp": {
          "0%": { opacity: "0", transform: "rotate(-14deg) scale(1.9)" },
          "60%": { opacity: "1", transform: "rotate(-7deg) scale(0.94)" },
          "100%": { opacity: "1", transform: "rotate(-7deg) scale(1)" }
        }
      },
      animation: {
        "accordion-down": "accordion-down 0.2s ease-out",
        "accordion-up": "accordion-up 0.2s ease-out",
        "fade-in": "fade-in 0.3s ease-out",
        "zoom-in": "zoom-in 0.2s ease-out",
        "slide-in-up": "slide-in-up 0.4s cubic-bezier(0.16, 1, 0.3, 1)",
        "decision-stamp": "decision-stamp 0.32s cubic-bezier(0.3, 0, 0.2, 1)"
      },
      fontFamily: {
        "decision-seal": ["Songti SC", "STSong", "Noto Serif SC", "serif"],
        sans: ["SF Pro Text", "SF Pro Display", "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", "system-ui", "sans-serif"],
        mono: ["SF Mono", "SFMono-Regular", "JetBrains Mono", "monospace"]
      }
    }
  },
  plugins: [require("tailwindcss-animate")]
};

export default config;
