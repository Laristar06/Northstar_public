import type { MetadataRoute } from "next";

/** PWA instalável. Sem service worker: no MVP não há escrita offline. */
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Northstar",
    short_name: "Northstar",
    description: "Gestão financeira pessoal",
    start_url: "/",
    display: "standalone",
    background_color: "#080F20",
    theme_color: "#080F20",
    lang: "pt-BR",
    icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }],
  };
}
