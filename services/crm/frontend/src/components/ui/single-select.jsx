import React, { useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from './popover';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '../../lib/utils';
import { Button } from './button';

export function SingleSelect({ options, value, onValueChange, placeholder, className, popoverClassName }) {
    const [open, setOpen] = useState(false);

    const handleSelect = (val) => {
        onValueChange(val);
        setOpen(false);
    };

    const displayValue = value === "all" || !value 
        ? placeholder 
        : options.find(opt => opt.value === value)?.label || placeholder;

    return (
        <Popover open={open} onOpenChange={setOpen}>
            <PopoverTrigger asChild>
                <Button
                    variant="outline"
                    role="combobox"
                    aria-expanded={open}
                    className={cn("w-full justify-between font-normal px-3", className)}
                >
                    <span className="truncate">{displayValue}</span>
                    <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
                </Button>
            </PopoverTrigger>
            <PopoverContent className={cn("w-[200px] p-0", popoverClassName)} align="start">
                <div className="max-h-[300px] overflow-y-auto w-full p-1 scrollbar-thin scrollbar-thumb-slate-200 dark:scrollbar-thumb-slate-800">
                    <div
                        onClick={() => handleSelect('all')}
                        className={cn(
                            "relative flex w-full cursor-pointer select-none items-center rounded-sm py-1.5 pl-8 pr-2 text-xs sm:text-sm outline-none hover:bg-accent hover:text-accent-foreground transition-colors",
                            (value === 'all' || !value) ? "bg-accent/50" : ""
                        )}
                    >
                        <span className="absolute left-2 flex h-3.5 w-3.5 items-center justify-center">
                            {(value === 'all' || !value) && <Check className="h-4 w-4" />}
                        </span>
                        <span>{placeholder || 'All'}</span>
                    </div>
                    {options.map((opt) => {
                        const isSelected = value === opt.value;
                        return (
                            <div
                                key={opt.value}
                                onClick={() => handleSelect(opt.value)}
                                className={cn(
                                    "relative flex w-full cursor-pointer select-none items-center rounded-sm py-1.5 pl-8 pr-2 text-xs sm:text-sm outline-none hover:bg-accent hover:text-accent-foreground transition-colors",
                                    isSelected ? "bg-accent/50" : ""
                                )}
                            >
                                <span className="absolute left-2 flex h-3.5 w-3.5 items-center justify-center">
                                    {isSelected && <Check className="h-4 w-4" />}
                                </span>
                                <span className="truncate">{opt.label}</span>
                            </div>
                        );
                    })}
                </div>
            </PopoverContent>
        </Popover>
    );
}
