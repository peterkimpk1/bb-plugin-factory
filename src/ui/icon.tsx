// The pages' icon: inline SVG from src/ui/icons.ts. An unknown name is a type
// error, never a silent fallback glyph.
import { createElement, type SVGProps } from "react";
import { ICONS, type IconName } from "./icons";

export type { IconName };

export function Icon({ name, className, ...rest }: { name: IconName; className?: string } & Omit<SVGProps<SVGSVGElement>, "name" | "ref">) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={16}
      height={16}
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      data-icon-root=""
      role={rest["aria-label"] === undefined ? undefined : "img"}
      className={className}
      {...rest}
    >
      {ICONS[name].map(([tag, attrs], index) => createElement(tag, { key: index, ...attrs }))}
    </svg>
  );
}
