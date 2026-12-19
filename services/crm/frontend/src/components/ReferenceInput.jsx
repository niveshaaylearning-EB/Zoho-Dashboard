import React, { useEffect, useId, useState } from 'react';
import { Input } from './ui/input';
import { getProspectiveReferences } from '../services/api';

/**
 * "Reference": who referred the lead. Free text, with the names already used offered as suggestions so the
 * same person is written the same way each time (Analytics counts leads per reference).
 */
export default function ReferenceInput({ value, onChange, className, placeholder = 'Who referred this lead? e.g. a client, partner or colleague' }) {
    const listId = useId();
    const [names, setNames] = useState([]);
    useEffect(() => {
        let alive = true;
        getProspectiveReferences().then((r) => { if (alive) setNames((r.data || []).map((x) => x.name)); }).catch(() => {});
        return () => { alive = false; };
    }, []);
    return (
        <>
            <Input value={value || ''} onChange={(e) => onChange(e.target.value)} maxLength={200} list={listId} autoComplete="off"
                placeholder={placeholder} className={className} />
            <datalist id={listId}>{names.map((n) => <option key={n} value={n} />)}</datalist>
        </>
    );
}
