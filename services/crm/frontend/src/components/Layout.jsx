import React, { useEffect, useState } from 'react';
import { NavLink, Outlet } from 'react-router-dom';
import { ArrowRightLeft, BadgeCheck, BarChart3, Globe, Inbox, MapPin, UserX, Users } from 'lucide-react';
import { currentUser, displayName, getPartnerConfig, getProspectiveSummary, getWebsiteLeadsSummary, isAdmin } from '../services/api';
import { Avatar } from './LeadBadges';
import { cn } from '../lib/utils';

// Shown inside the Niveshaay dashboard, under its top bar: sign-out, the account menu and the
// light/dark switch are the dashboard's, so this header only carries the CRM's own pages.

const ROLE_LABEL = { admin: 'Admin', rm: 'Relationship Manager', user: 'Team member' };

const NAV = [
    { to: '/', label: 'Leads', Icon: Users, end: true, badge: 'due_today', badgeTitle: 'follow-ups due today' },
    { to: '/meetings', label: 'Physical Meetings', Icon: MapPin, badge: 'in_person_today', badgeTitle: 'in-person meetings today' },
    { to: '/confirmed', label: 'Confirmed', Icon: BadgeCheck },
    { to: '/not-interested', label: 'Not Interested', Icon: UserX },
    { to: '/transferred-aif', label: 'Transferred to AIF', Icon: ArrowRightLeft },
    { to: '/from-aif', label: 'From AIF', Icon: Inbox, badge: 'aif_unassigned', badgeTitle: 'leads from AIF to assign' },
    { to: '/website-leads', label: 'Website Leads', Icon: Globe, badge: 'web_new', badgeTitle: 'new website enquiries to assign' },
    { to: '/analytics', label: 'Analytics', Icon: BarChart3 },
];

export default function Layout() {
    const user = currentUser();
    const [summary, setSummary] = useState(null);

    useEffect(() => {
        let alive = true;
        // The From AIF and Website Leads badges (admin only): what still needs an RM.
        const load = () => Promise.all([
            getProspectiveSummary().then((r) => r.data).catch(() => null),
            isAdmin(user) ? getPartnerConfig().then((r) => r.data?.unassigned || 0).catch(() => 0) : Promise.resolve(0),
            isAdmin(user) ? getWebsiteLeadsSummary().then((r) => r.data?.new || 0).catch(() => 0) : Promise.resolve(0),
        ]).then(([s, aif, web]) => { if (alive && s) setSummary({ ...s, aif_unassigned: aif, web_new: web }); });
        load();
        const t = setInterval(load, 120000);
        window.addEventListener('crm:refresh', load);
        return () => { alive = false; clearInterval(t); window.removeEventListener('crm:refresh', load); };
    }, []); // eslint-disable-line react-hooks/exhaustive-deps

    const item = (n, mobile) => {
        const Icon = n.Icon;
        const count = n.badge && summary ? summary[n.badge] : 0;
        return (
            <NavLink key={n.to} to={n.to} end={n.end}
                className={({ isActive }) => cn('relative inline-flex items-center gap-1.5 rounded-lg font-medium transition-all',
                    mobile ? 'flex-1 justify-center px-2 py-1.5 text-xs' : 'px-3 py-1.5 text-sm',
                    isActive ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-900/30 dark:text-indigo-200' : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800')}>
                <Icon className={mobile ? 'h-3.5 w-3.5' : 'h-4 w-4'} />{n.label}
                {count > 0 && <span title={`${count} ${n.badgeTitle}`} className="ml-0.5 rounded-full bg-amber-100 px-1.5 text-[10px] font-semibold leading-4 tabular-nums text-amber-800 dark:bg-amber-900/40 dark:text-amber-200">{count}</span>}
            </NavLink>
        );
    };

    return (
        <div className="min-h-screen text-foreground">
            <header className="sticky top-0 z-40 border-b border-slate-200/80 bg-white/80 backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/80">
                <div className="mx-auto flex h-14 max-w-7xl items-center gap-4 px-4">
                    <div className="leading-tight">
                        <div className="font-heading text-lg font-medium tracking-tight">CRM</div>
                        <div className="hidden text-[10px] uppercase tracking-[0.18em] text-slate-500 sm:block">Prospects &amp; pipeline</div>
                    </div>
                    <nav className="ml-3 hidden items-center gap-1 sm:flex">{NAV.map((n) => item(n, false))}</nav>
                    <div className="ml-auto flex items-center gap-2">
                        <div className="hidden items-center gap-2.5 sm:flex">
                            <Avatar name={displayName(user) || user?.email_id} size="sm" />
                            <div className="text-right">
                                <div className="text-sm font-medium leading-tight">{displayName(user) || user?.email_id}</div>
                                <div className="text-[11px] text-slate-500">{ROLE_LABEL[user?.role] || user?.role}</div>
                            </div>
                        </div>
                    </div>
                </div>
                <nav className="flex items-center gap-1 border-t border-slate-100 px-2 py-1 dark:border-slate-800 sm:hidden">{NAV.map((n) => item(n, true))}</nav>
            </header>
            <main className="mx-auto max-w-7xl px-4 py-5 animate-fade-up">
                <Outlet />
            </main>
        </div>
    );
}
