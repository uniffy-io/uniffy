import { defineConfig } from "astro/config";
import sitemap from "@astrojs/sitemap";
import starlight from "@astrojs/starlight";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  site: "https://uniffy.io",
  integrations: [
    starlight({
      title: "Uniffy Docs",
      logo: {
        src: "./src/assets/uniffy-glyph.png",
        alt: "Uniffy",
        replacesTitle: false,
      },
      favicon: "/favicon.ico",
      customCss: ["./src/styles/global.css", "./src/styles/starlight.css"],
      components: {
        Header: "./src/components/docs/DocsHeader.astro",
        Footer: "./src/components/docs/DocsFooter.astro",
        Sidebar: "./src/components/docs/DocsSidebar.astro",
        Pagination: "./src/components/docs/DocsPagination.astro",
        MobileMenuFooter: "./src/components/docs/DocsMobileMenuFooter.astro",
      },
      social: [
        {
          icon: "github",
          label: "GitHub",
          href: "https://github.com/uniffy-io/uniffy",
        },
      ],
      sidebar: [
        {
          label: "Introduction",
          items: [
            { label: "Overview", link: "/docs/" },
            { label: "Principles", link: "/docs/principles/" },
            { label: "FAQ", link: "/faq" },
          ],
        },
        {
          label: "User Guide",
          items: [{ autogenerate: { directory: "docs/user" } }],
        },
        {
          label: "Administration Guide",
          items: [
            "docs/administration",
            { label: "Access", items: [{ autogenerate: { directory: "docs/administration/access" } }] },
            { label: "Security", items: [{ autogenerate: { directory: "docs/administration/security" } }] },
            { label: "Workspace", items: [{ autogenerate: { directory: "docs/administration/workspace" } }] },
          ],
        },
        {
          label: "Deployment Guide",
          items: [
            "docs/deployment",
            {
              label: "Installation",
              items: [
                "docs/deployment/install-k3s",
                "docs/deployment/install-kubernetes",
                "docs/deployment/calls",
                "docs/deployment/edges",
              ],
            },
            {
              label: "Configuration",
              items: [
                "docs/deployment/configure",
                "docs/deployment/postgresql",
                "docs/deployment/valkey",
                "docs/deployment/video-processing",
                "docs/deployment/calendar-sync",
              ],
            },
            {
              label: "Operations",
              items: [
                "docs/deployment/upgrades",
                "docs/deployment/backups",
                "docs/deployment/admins-and-operators",
                "docs/deployment/account-deletion",
                "docs/deployment/recovery",
              ],
            },
            {
              label: "Security",
              items: ["docs/deployment/hardening", "docs/deployment/verify"],
            },
            {
              label: "Reference",
              items: ["docs/deployment/system-architecture", "docs/deployment/licensing"],
            },
          ],
        },
        {
          label: "Legal",
          items: [{ autogenerate: { directory: "docs/legal" } }],
        },
      ],
      disable404Route: true,
    }),
    sitemap({
      filter: (page) => new URL(page).pathname.replace(/\/$/, "") !== "/cloud",
    }),
  ],
  vite: {
    plugins: [tailwindcss()],
    server: {
      allowedHosts: true,
    },
  },
});
