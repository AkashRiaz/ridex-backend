export type TSitemapType = "listings" | "dealers" | "blog" | "pages";

// one <url> of a sitemap; the frontend adds its own origin to `path`
export interface ISitemapEntry {
  path: string;
  lastModified: Date;
  images?: string[];
}

export interface ISitemapIndex {
  pageSize: number;
  // number of sitemap pages per type (0 when the type has no URLs)
  pages: Record<TSitemapType, number>;
}
