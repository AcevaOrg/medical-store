import { useMemo, useState } from 'react';
import { Check, ChevronsUpDown, User } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import type { Customer } from '@/types/pos';

const SHOWN = 50;

interface CustomerPickerProps {
  customers: Customer[];
  /** Selected customer id, or '' for none. */
  value: string;
  onChange: (id: string) => void;
  placeholder?: string;
  /** When set, a first row clears the choice. */
  noneLabel?: string;
  className?: string;
  showBalance?: boolean;
}

/**
 * A customer list you can type into. It shows the best 50 matches (name or phone), never the whole
 * list, so it stays quick with thousands of customers.
 */
export function CustomerPicker({ customers, value, onChange, placeholder = 'Select a customer', noneLabel, className, showBalance }: CustomerPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const selected = useMemo(() => customers.find((c) => c.id === value), [customers, value]);

  const matches = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return customers.slice(0, SHOWN);
    const found: Customer[] = [];
    for (const c of customers) {
      if (c.name.toLowerCase().includes(q) || (c.phone || '').toLowerCase().includes(q)) {
        found.push(c);
        if (found.length >= SHOWN) break;
      }
    }
    return found;
  }, [customers, query]);

  const pick = (id: string) => {
    onChange(id);
    setOpen(false);
    setQuery('');
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          className={cn('w-full justify-between bg-background font-normal', className)}
        >
          <span className={cn('flex items-center gap-2 truncate', !selected && 'text-muted-foreground')}>
            <User className="h-4 w-4 shrink-0 text-muted-foreground" />
            {selected ? `${selected.name}${selected.phone ? ` (${selected.phone})` : ''}` : placeholder}
          </span>
          <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[--radix-popover-trigger-width] p-0" align="start">
        <Command shouldFilter={false}>
          <CommandInput placeholder="Type a name or phone" value={query} onValueChange={setQuery} />
          <CommandList>
            <CommandEmpty>No customer found.</CommandEmpty>
            <CommandGroup>
              {noneLabel && (
                <CommandItem value="__none__" onSelect={() => pick('')}>
                  {noneLabel}
                </CommandItem>
              )}
              {matches.map((c) => (
                <CommandItem key={c.id} value={c.id} onSelect={() => pick(c.id)}>
                  <Check className={cn('mr-2 h-4 w-4', c.id === value ? 'opacity-100' : 'opacity-0')} />
                  <span>{c.name}</span>
                  <span className="ml-2 text-xs text-muted-foreground">({c.phone})</span>
                  {showBalance && c.balance > 0 && (
                    <span className="ml-auto text-xs text-red-500">Rs. {c.balance.toLocaleString()}</span>
                  )}
                </CommandItem>
              ))}
              {customers.length > matches.length && !query && (
                <p className="px-2 py-1.5 text-xs text-muted-foreground">Showing the first {SHOWN}. Type to search the rest.</p>
              )}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
