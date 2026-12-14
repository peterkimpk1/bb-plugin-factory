// The date range picker on the Dashboard and the Runs list: four presets, or
// whole days between two dates. It hands back a range key (src/range.ts).
// Both pages share the range picked, while the panel stays open.
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { cn } from "@/lib/utils";
import { DEFAULT_RANGE_KEY, LAST_DAYS, RANGE_MAX_DAYS, parseRangeKey, rangeKey, rangeLabel } from "../range";
import { Icon } from "./icon";

/** The range last picked on either page. Memory only; a reload starts at the default. */
let lastRange = DEFAULT_RANGE_KEY;
export function useSharedRange(): [string, (key: string) => void] {
  const [range, setRange] = useState(lastRange);
  return [
    range,
    (key) => {
      lastRange = key;
      setRange(key);
    },
  ];
}

const today = () => new Date().toISOString().slice(0, 10);

export function RangePicker({ value, onChange, note }: { value: string; onChange: (key: string) => void; note?: string }) {
  const [open, setOpen] = useState(false);
  const range = parseRangeKey(value);
  const [from, setFrom] = useState(range?.kind === "between" ? range.from : "");
  const [to, setTo] = useState(range?.kind === "between" ? range.to : today());
  const custom = from === "" || to === "" ? null : parseRangeKey(`${from}..${to}`);
  const pick = (key: string) => {
    onChange(key);
    setOpen(false);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        aria-label="Date range"
        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-md border border-input px-2.5 text-sm hover:bg-state-hover focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring data-[state=open]:bg-state-active"
      >
        <Icon name="Calendar" className="hidden size-4 shrink-0 text-muted-foreground sm:block" aria-hidden />
        <span className="whitespace-nowrap">{range === null ? "Date range" : rangeLabel(range)}</span>
        <Icon name="ChevronDown" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      </PopoverTrigger>
      <PopoverContent className="w-72 p-1" aria-label="Date range">
        <div role="listbox" aria-label="Presets">
          {LAST_DAYS.map((days) => {
            const key = rangeKey({ kind: "last", days });
            return (
              <button
                key={key}
                type="button"
                role="option"
                aria-selected={key === value}
                onClick={() => pick(key)}
                className="flex w-full cursor-pointer items-center gap-2 rounded-sm px-2 py-1.5 text-left text-sm hover:bg-state-hover focus-visible:bg-state-hover focus-visible:outline-none"
              >
                <Icon name="Check" className={cn("size-4 shrink-0", key === value ? "opacity-100" : "opacity-0")} aria-hidden />
                {rangeLabel({ kind: "last", days })}
              </button>
            );
          })}
        </div>
        <form
          className="mt-1 space-y-2 border-t border-border px-2 pb-1.5 pt-2"
          onSubmit={(event) => {
            event.preventDefault();
            if (custom !== null) pick(rangeKey(custom));
          }}
        >
          <p className="text-xs text-muted-foreground">Between dates (UTC)</p>
          <div className="flex items-center gap-1.5">
            <input type="date" aria-label="From" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} className="h-8 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-sm" />
            <input type="date" aria-label="To" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} className="h-8 min-w-0 flex-1 rounded-md border border-input bg-transparent px-2 text-sm" />
          </div>
          {from !== "" && to !== "" && custom === null ? <p className="text-xs text-destructive">Pick a start on or before the end, at most {RANGE_MAX_DAYS} days.</p> : null}
          <Button type="submit" size="sm" className="w-full" disabled={custom === null}>
            Apply
          </Button>
        </form>
        {note === undefined ? null : <p className="border-t border-border px-2 py-1.5 text-xs text-muted-foreground">{note}</p>}
      </PopoverContent>
    </Popover>
  );
}
