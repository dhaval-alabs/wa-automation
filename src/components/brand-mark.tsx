// Mindbird's logo: the origami bird over a chat card.
//
// One component, so the sidebar, sign-in, sign-up and owner console all show
// the same mark. Served as a static file (no image optimiser): it is 12 KB and
// shown small.
import Image from "next/image";
import logo from "./mindbird-logo.png";

export function BrandMark({ size = 36, alt = "", className = "" }: { size?: number; alt?: string; className?: string }) {
  return <Image src={logo} alt={alt} width={size} height={size} unoptimized priority className={`shrink-0 ${className}`} />;
}
