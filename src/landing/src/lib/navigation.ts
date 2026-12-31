export interface NavLink {
  href: string;
  label: string;
  icon: "mention" | "cpu" | "shield" | "compass" | "tag" | "book" | "newspaper" | "github";
  external?: boolean;
  spyId?: string;
  matchPrefix?: string;
}

/** Sections of the landing page. The caption shows in the mobile menu only. */
export const sectionLinks: (NavLink & { caption: string })[] = [
  { href: "/#product", label: "Product", icon: "mention", spyId: "product", caption: "Mention anything with @" },
  { href: "/#ai", label: "AI", icon: "cpu", spyId: "ai", caption: "Agents on your terms" },
  { href: "/#sovereign", label: "Sovereign", icon: "shield", spyId: "sovereign", caption: "Your data, your servers" },
  { href: "/#principles", label: "Principles", icon: "compass", spyId: "principles", caption: "One product, never forked" },
  { href: "/#pricing", label: "Pricing", icon: "tag", spyId: "pricing", caption: "Free to self host" },
];

export const resourceLinks: NavLink[] = [
  { href: "/docs/", label: "Docs", icon: "book", matchPrefix: "/docs/" },
  { href: "/blog/", label: "Blog", icon: "newspaper", matchPrefix: "/blog/" },
  { href: "https://github.com/uniffy-io/uniffy", label: "GitHub", icon: "github", external: true },
];

export const isCurrentLink = (link: NavLink, path: string): boolean =>
  link.matchPrefix !== undefined && path.startsWith(link.matchPrefix);
