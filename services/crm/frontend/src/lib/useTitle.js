import { useEffect } from 'react';

// Browser tab title per page: "Leads · Niveshaay CRM".
export default function useTitle(title) {
    useEffect(() => {
        const prev = document.title;
        document.title = title ? `${title} · Niveshaay CRM` : 'Niveshaay CRM';
        return () => { document.title = prev; };
    }, [title]);
}
