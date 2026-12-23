import type { Metadata } from "next";

export const homeMetadata = {
  title: "OpenWork — Open-Source Claude Cowork Alternative for Teams",
  description: "Frontier Lab UX. Without the lock-in. Give employees AI agents with your models, gateway and infrastructure. Free for teams of up to 5. Book an enterprise demo."
};

const socialImage = {
  url: "/openwork-social.png",
  width: 1200,
  height: 630,
  alt: "OpenWork — Frontier Lab UX. Without the lock-in."
};

export const baseOpenGraph = {
  type: "website",
  siteName: "OpenWork",
  locale: "en_US",
  images: [socialImage]
} satisfies Metadata["openGraph"];

export const baseTwitter = {
  card: "summary_large_image",
  images: [socialImage]
} satisfies Metadata["twitter"];

export function withSocialMetadata(metadata: Metadata): Metadata {
  const title = metadata.openGraph?.title ?? metadata.title ?? undefined;
  const description = metadata.openGraph?.description ?? metadata.description ?? undefined;

  return {
    ...metadata,
    openGraph: {
      ...baseOpenGraph,
      ...metadata.openGraph,
      title,
      description,
      images: baseOpenGraph.images
    },
    twitter: {
      ...metadata.twitter,
      ...baseTwitter,
      title: metadata.twitter?.title ?? title,
      description: metadata.twitter?.description ?? description
    }
  };
}
