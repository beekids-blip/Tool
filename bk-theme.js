/* Bee Kids 共用 Tailwind 色彩與字型（需放在 Tailwind CDN 之後） */
tailwind.config = {
  theme: {
    extend: {
      fontFamily: {
        sans: ["Noto Sans TC", "Microsoft JhengHei", "sans-serif"],
        display: ["Fredoka", "Noto Sans TC", "sans-serif"]
      },
      colors: {
        honey: { DEFAULT: "#F5B700", soft: "#FFF1BF" },
        emerald: { "50": "#EDF4E8", "100": "#DCEBDD", "200": "#BBD8C2", "300": "#8FBC9D", "400": "#5E9A75", "500": "#3F8060", "600": "#2F6B52", "700": "#1E4D3B", "800": "#18402F", "900": "#143528", "950": "#0C241B" },
        stone: { "50": "#FBFDF8", "100": "#EDF4E8", "200": "#D8E3D2", "300": "#C2D1BC", "400": "#8A998F", "500": "#5B6B62", "600": "#48574E", "700": "#35443B", "800": "#22302A", "900": "#17221D", "950": "#0E1612" }
      }
    }
  }
};
