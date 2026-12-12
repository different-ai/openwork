import { notFound } from "next/navigation";
import { guideMetadata, renderGuideArticle } from "../../../components/guide-article";
import { findGuide, guides } from "../../../lib/guides";

type Props = { params: Promise<{ slug: string }> };

export const dynamicParams = false;

export function generateStaticParams() {
  return guides.filter((guide) => !guide.path).map((guide) => ({ slug: guide.slug }));
}

export async function generateMetadata({ params }: Props) {
  const guide = findGuide((await params).slug);
  return guide ? guideMetadata(guide) : {};
}

export default async function Guide({ params }: Props) {
  const guide = findGuide((await params).slug);
  if (!guide || guide.path) notFound();
  return renderGuideArticle(guide);
}
