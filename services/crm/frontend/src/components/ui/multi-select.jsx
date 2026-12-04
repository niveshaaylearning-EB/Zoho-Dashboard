import React, { useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from './popover';
import { Check, ChevronDown } from 'lucide-react';
import { cn } from '../../lib/utils';
import { Button } from './button';

export function MultiSelect({ options, selected, onChange, placeholder, className, disabled, disabledOptions = [] }) {
    const [open, setOpen] = useState(false);

    if (disabled && open) setOpen(false);

    const toggleOption = (value) => {
        if (disabledOptions.includes(value)) return;
        
        if (value === 'all') {
            onChange([]);
            return;
        }

        const newSelected = safeSelected.includes(value)
            ? safeSelected.filter(item => item !== value)
            : [...safeSelected, value];
        onChange(newSelected);
    };
    const safeSelected = Array.isArray(selected) ? selected : [];

    const isAllSelected = safeSelected.length === 0;

    // Find labels for selected items to display (up to 2)
    const selectedLabels = safeSelected
        .map(val => options.find(opt => opt.value === val)?.label)
        .filter(Boolean);

    let displayValue = placeholder;
    if (!isAllSelected) {
        if (selectedLabels.length === 1) {
            displayValue = selectedLabels[0];
        } else if (selectedLabels.length === 2) {
            displayValue = `${selectedLabels[0]}, ${selectedLabels[1]}`;
        } else {
            displayValue = `${safeSelected.length} selected`;
        }
    }

    return (
        <Popover open={open} onOpenChange={disabled ? undefined : setOpen}>
            <PopoverTrigger asChild>
                <Button
                    variant="outline"
                    role="combobox"
                    aria-expanded={open}
                    className={cn("w-full justify-between font-normal px-3", className, disabled && "opacity-50 cursor-not-allowed bg-muted/50")}
                    disabled={disabled}
                >
                    <span className="truncate">{displayValue}</span>
                    <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
                </Button>
            </PopoverTrigger>
            <PopoverContent className="w-[200px] p-0" align="start">
                <div className="max-h-[300px] overflow-y-auto w-full p-1 space-y-1">
                    <div
                        onClick={() => !disabledOptions.includes('all') && toggleOption('all')}
                        className={cn(
                            "flex items-center gap-2 rounded-sm px-2 py-1.5 text-sm cursor-pointer hover:bg-accent hover:text-accent-foreground",
                            disabledOptions.includes('all') && "opacity-50 cursor-not-allowed hover:bg-transparent"
                        )}
                    >
                        <div className={cn(
                            "flex items-center justify-center h-4 w-4 rounded border border-primary shrink-0",
                            isAllSelected ? "bg-primary text-primary-foreground" : "opacity-50"
                        )}>
                            {isAllSelected && <Check className="h-3 w-3" />}
                        </div>
                        <span>All</span>
                    </div>
                    {options.map((opt) => {
                        const isSelected = safeSelected.includes(opt.value);
                        const isDisabled = disabledOptions.includes(opt.value);
                        return (
                            <div
                                key={opt.value}
                                onClick={() => !isDisabled && toggleOption(opt.value)}
                                className={cn(
                                    "flex items-center gap-2 rounded-sm px-2 py-1.5 text-sm cursor-pointer hover:bg-accent hover:text-accent-foreground",
                                    isDisabled && "opacity-50 cursor-not-allowed hover:bg-transparent"
                                )}
                            >
                                <div className={cn(
                                    "flex items-center justify-center h-4 w-4 rounded border border-primary shrink-0",
                                    isSelected ? "bg-primary text-primary-foreground" : "opacity-50"
                                )}>
                                    {isSelected && <Check className="h-3 w-3" />}
                                </div>
                                <span className="truncate">{opt.label}</span>
                            </div>
                        );
                    })}
                </div>
            </PopoverContent>
        </Popover>
    );
}
