// The Runs page's one filter menu: all runs, a status, or a check-in such as
// Needs you. It looks like the date range picker beside it.
import { useState } from "react";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { Icon } from "./icon";

export type ShowOption = {
  key: string;
  label: string;
  count: number | null;
  /** Something here needs you: the trigger carries an amber dot while another option is picked. */
  attention?: boolean;
  title?: string;
  /** Starts a new group, under a rule. */
  divided?: boolean;
};

export function ShowPicker({ options, value, onPick }: { options: ShowOption[]; value: string; onPick: (key: string) => void }) {
  const [open, setOpen] = useState(false);
  const picked = options.find((option) => option.key === value) ?? options[0];
  const waiting = options.find((option) => option.attention === true && option.key !== value && (option.count ?? 0) > 0);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label="Show"
        className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-input px-2.5 text-sm hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-state-active"
      >
        <Icon name="ListFilter" className="hidden size-4 shrink-0 text-muted-foreground sm:block" aria-hidden />
        <span className="whitespace-nowrap">{picked.label}</span>
        {waiting === undefined ? null : (
          <span className="size-1.5 shrink-0 rounded-full bg-amber-500" title={`${waiting.label}: ${waiting.count}`}>
            <span className="sr-only">
              {waiting.label}: {waiting.count}
            </span>
          </span>
        )}
        <Icon name="ChevronDown" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-56 p-1" aria-label="Show">
        <div role="listbox" aria-label="Show">
          {options.map((option) => (
            <button
              key={option.key}
              type="button"
              role="option"
              aria-selected={option.key === value}
              title={option.title}
              onClick={() => {
                onPick(option.key);
                setOpen(false);
              }}
              className={cn(
                "flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-state-hover focus-visible:bg-state-hover focus-visible:outline-none",
                option.divided && "mt-1 border-t border-border pt-2",
              )}
            >
              <Icon name="Check" className={cn("size-4 shrink-0", option.key === value ? "opacity-100" : "opacity-0")} aria-hidden />
              <span className="flex-1">{option.label}</span>
              {option.count === null ? null : (
                <span className={cn("font-mono text-xs tabular-nums", option.attention && option.count > 0 ? "text-amber-700 dark:text-amber-300" : "text-muted-foreground")}>{option.count}</span>
              )}
            </button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
