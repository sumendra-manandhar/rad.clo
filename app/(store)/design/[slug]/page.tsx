import type { Metadata } from "next";
import { Suspense } from "react";
import { notFound } from "next/navigation";
import { connection } from "next/server";
import { getStorefront } from "@/lib/server/store";
import CustomizeStudio from "@/components/CustomizeStudio";

// A store design's product page: the design on a 3D garment, with colour,
// size and price, and other prints from the same category to try on.
// "Customize" opens the 3D studio (/customize) with it.

async function findDesign(slug: string) {
  const { designs } = await getStorefront();
  return designs.find((d) => d.slug === slug);
}

export async function generateMetadata({ params }: PageProps<"/design/[slug]">): Promise<Metadata> {
  const { slug } = await params;
  const d = await findDesign(slug);
  if (!d) return { title: "Design not found" };
  const description =
    d.description ||
    `${d.name} printed on a t-shirt or hoodie. See it in 3D, pick your colour and size, and get it delivered anywhere in Nepal.`;
  return {
    title: `${d.name} T-Shirt & Hoodie`,
    description,
    alternates: { canonical: `/design/${d.slug}` },
    openGraph: { title: `${d.name} — Rad.Clo`, description, images: [{ url: d.image }] },
  };
}

export default async function DesignPage({ params }: PageProps<"/design/[slug]">) {
  await connection(); // always show the latest designs and prices from /admin
  const { slug } = await params;
  const { categories, designs, pricing } = await getStorefront();
  if (!designs.some((d) => d.slug === slug)) notFound();
  return (
    <Suspense fallback={<div className="py-24 text-center text-sm text-muted">Loading…</div>}>
      <CustomizeStudio categories={categories} designs={designs} pricing={pricing} productSlug={slug} />
    </Suspense>
  );
}
