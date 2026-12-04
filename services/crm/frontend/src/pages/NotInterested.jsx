import React from 'react';
import { UserX } from 'lucide-react';
import ClosedLeadsList from '../components/ClosedLeadsList';

// Leads marked Not Interested; revived from here when they come back.
export default function NotInterested() {
    return (
        <ClosedLeadsList status="Not Interested" title="Not Interested" Icon={UserX}
            intro="Leads that said no. Nothing is deleted: when someone comes back, revive the lead and its whole history comes with it."
            emptyTitle="No leads marked not interested" emptyText="Leads marked not interested on the Leads page land here and can be revived any time."
            dateLabel="Marked not interested" noteLabel="Reason / last note"
            reviveHint="Why now? (optional) e.g. called back after 6 months, wants to start with the Green Energy basket" />
    );
}
