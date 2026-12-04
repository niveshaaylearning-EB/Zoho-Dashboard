import React, { useMemo, useState } from 'react';
import { DndContext, DragOverlay, PointerSensor, closestCorners, useDraggable, useDroppable, useSensor, useSensors } from '@dnd-kit/core';
import { GripVertical, Inbox } from 'lucide-react';
import { Avatar, CategoryChip, NextMeeting, StatusBadge, TEMP, TypeChip, cleanText } from './LeadBadges';
import { cn } from '../lib/utils';

// Board view: open leads as cards in Hot / Warm / Cold / Unsorted columns. Dragging a card to another
// column sets its temperature (owner or admin only); clicking a card opens the lead.
const COLUMNS = [
    { key: 'Hot', title: 'Hot', hint: 'Ready to move' },
    { key: 'Warm', title: 'Warm', hint: 'Interested, nurturing' },
    { key: 'Cold', title: 'Cold', hint: 'Low intent for now' },
    { key: '', title: 'Unsorted', hint: 'Set a temperature' },
];

const Card = ({ lead, onOpen, dragging, canDrag }) => (
    <div className={cn('group rounded-xl border border-slate-200 bg-white p-3 transition-all hover:border-slate-300 hover:shadow-soft dark:border-slate-800 dark:bg-slate-900 dark:hover:border-slate-700',
        dragging && 'rotate-1 opacity-90 shadow-lift ring-2 ring-indigo-300')}>
        <div className="flex items-start gap-2.5">
            <Avatar name={lead.name} size="sm" />
            <div className="min-w-0 flex-1">
                <button onClick={() => onOpen(lead)} className="block w-full truncate text-left text-[13px] font-medium text-slate-900 transition-colors hover:text-indigo-600 dark:text-slate-100 dark:hover:text-indigo-300">{lead.name}</button>
                <div className="truncate text-[11px] text-slate-500 dark:text-slate-400">{lead.handled_by || '—'}{cleanText(lead.city) ? ` · ${cleanText(lead.city)}` : ''}</div>
            </div>
            {canDrag && <GripVertical className="h-4 w-4 shrink-0 text-slate-300 opacity-0 transition-opacity group-hover:opacity-100" />}
        </div>
        {(lead.lead_type || lead.category_interest) && <div className="mt-2 flex flex-wrap gap-1"><TypeChip value={lead.lead_type} /><CategoryChip value={lead.category_interest} /></div>}
        <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
            <StatusBadge value={lead.current_status} />
            {lead.next_meeting_at && <NextMeeting at={lead.next_meeting_at} mode={lead.next_meeting_mode} className="text-[11px]" />}
        </div>
    </div>
);

const DraggableCard = ({ lead, onOpen, canDrag }) => {
    const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: lead.id, data: { lead }, disabled: !canDrag });
    return (
        <div ref={setNodeRef} {...attributes} {...listeners} className={cn(canDrag ? 'cursor-grab active:cursor-grabbing' : '', isDragging && 'opacity-30')}>
            <Card lead={lead} onOpen={onOpen} canDrag={canDrag} />
        </div>
    );
};

const Column = ({ col, leads, onOpen, canEditRow }) => {
    const { setNodeRef, isOver } = useDroppable({ id: `col:${col.key}` });
    const temp = TEMP[col.key];
    const Icon = temp ? temp.Icon : Inbox;
    return (
        <div ref={setNodeRef} className={cn('flex min-h-[40vh] flex-col rounded-2xl border border-slate-200/80 bg-slate-50/70 transition-colors dark:border-slate-800 dark:bg-slate-900/40',
            isOver && 'border-indigo-300 bg-indigo-50/60 dark:border-indigo-700 dark:bg-indigo-900/10')}>
            <div className="px-3 pb-2 pt-3">
                <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-2 text-sm font-semibold text-slate-800 dark:text-slate-100">
                        <span className={cn('flex h-6 w-6 items-center justify-center rounded-md', temp ? temp.box : 'bg-slate-200/70 text-slate-500 dark:bg-slate-800 dark:text-slate-400')}><Icon className="h-3.5 w-3.5" /></span>
                        {col.title}
                    </span>
                    <span className="rounded-full bg-white px-2 py-0.5 text-[11px] font-semibold tabular-nums text-slate-600 ring-1 ring-inset ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700">{leads.length}</span>
                </div>
                <div className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">{col.hint}</div>
            </div>
            <div className="thin-scroll flex max-h-[62vh] flex-1 flex-col gap-2 overflow-y-auto p-2">
                {leads.map((l) => <DraggableCard key={l.id} lead={l} onOpen={onOpen} canDrag={canEditRow(l)} />)}
                {leads.length === 0 && <div className="m-2 rounded-xl border border-dashed border-slate-200 p-4 text-center text-xs text-slate-400 dark:border-slate-800">Drop leads here</div>}
            </div>
        </div>
    );
};

export default function LeadBoard({ leads, onOpen, onMove, canEditRow }) {
    const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
    const [active, setActive] = useState(null);
    const grouped = useMemo(() => {
        const g = { Hot: [], Warm: [], Cold: [], '': [] };
        leads.forEach((l) => { (g[l.lead_temperature] || g['']).push(l); });
        return g;
    }, [leads]);

    const onDragEnd = ({ active: a, over }) => {
        setActive(null);
        if (!over || !String(over.id).startsWith('col:')) return;
        const target = String(over.id).slice(4);
        const lead = a.data.current?.lead;
        if (!lead || (lead.lead_temperature || '') === target) return;
        onMove(lead, target || null);
    };

    return (
        <DndContext sensors={sensors} collisionDetection={closestCorners} onDragStart={({ active: a }) => setActive(a.data.current?.lead)} onDragEnd={onDragEnd} onDragCancel={() => setActive(null)}>
            <div className="grid gap-3 p-3 sm:grid-cols-2 xl:grid-cols-4">
                {COLUMNS.map((c) => <Column key={c.key || 'none'} col={c} leads={grouped[c.key]} onOpen={onOpen} canEditRow={canEditRow} />)}
            </div>
            <DragOverlay dropAnimation={{ duration: 180 }}>{active ? <div className="w-64"><Card lead={active} onOpen={() => {}} dragging /></div> : null}</DragOverlay>
        </DndContext>
    );
}
