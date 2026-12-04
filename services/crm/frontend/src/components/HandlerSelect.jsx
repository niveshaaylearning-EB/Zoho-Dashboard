import React, { useEffect, useState } from 'react';
import { SingleSelect } from './ui/single-select';
import { getTeamUsers } from '../services/api';

let cache = null;

// Admin-only "Handled By" picker: one entry per team member under their canonical handler name
// (e.g. "Yugal Rathi"), so the same person is never stored under two spellings.
export default function HandlerSelect({ value, onChange, placeholder = 'Select handler', className }) {
    const [users, setUsers] = useState(cache || []);

    useEffect(() => {
        if (cache) return;
        getTeamUsers().then((r) => { cache = r.data?.users || []; setUsers(cache); }).catch(() => setUsers([]));
    }, []);

    const names = [...new Set(users.map((u) => u.handler_name || u.name || u.email_id).filter(Boolean))].sort((a, b) => a.localeCompare(b));
    if (value && !names.includes(value)) names.unshift(value);   // keep a legacy / external name selectable

    return (
        <SingleSelect value={value || ''} onValueChange={(v) => onChange(v === 'all' ? '' : v)}
            options={names.map((n) => ({ value: n, label: n }))} placeholder={placeholder} className={className} />
    );
}
