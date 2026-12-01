// Demo stand-in for `@get-bb/plugin-sdk/app`: only the Icon the pages use.
// BB's own Icon resolves the same Lucide names.
import type { SVGProps } from "react";
import {
  Ban,
  Check,
  ChevronRight,
  ChevronsUpDown,
  Circle,
  CircleCheck,
  CircleX,
  CloudOff,
  Compass,
  ExternalLink,
  FolderGit2,
  GitMerge,
  GitPullRequest,
  GitPullRequestDraft,
  Hammer,
  Hand,
  ListFilter,
  LoaderCircle,
  Monitor,
  RefreshCw,
  ScanEye,
  Search,
  SearchX,
  Terminal,
  TriangleAlert,
  Wallet,
  Clock,
  GitBranch,
  CircleHelp,
  X,
  type LucideIcon,
} from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  Ban,
  Check,
  ChevronRight,
  ChevronsUpDown,
  Circle,
  CircleCheck,
  CircleX,
  CloudOff,
  Compass,
  ExternalLink,
  FolderGit2,
  GitMerge,
  GitPullRequest,
  GitPullRequestDraft,
  Hammer,
  Hand,
  ListFilter,
  LoaderCircle,
  Monitor,
  RefreshCw,
  ScanEye,
  Search,
  SearchX,
  Terminal,
  TriangleAlert,
  Wallet,
  Clock,
  GitBranch,
  CircleHelp,
  X,
};

export type ExperimentalIconProps = { name: string; className?: string } & Omit<SVGProps<SVGSVGElement>, "name" | "ref">;

export function experimental_Icon({ name, className, ...rest }: ExperimentalIconProps) {
  const Component = ICONS[name] ?? Circle;
  return <Component data-icon-root="" width={16} height={16} strokeWidth={2} className={className} {...(rest as object)} />;
}
