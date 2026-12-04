import { useEffect, useMemo, useRef, useState } from 'react';
import type { User } from 'firebase/auth';
import type { Timestamp } from 'firebase/firestore';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  Database,
  Eye,
  LogOut,
  Menu,
  PanelLeft,
  PanelLeftClose,
  PanelLeftOpen,
} from 'lucide-react';
import type { ActiveSession, StaffRole, StaffUser, TabKey } from '../types/hostel';
import type { SidebarMode } from './Sidebar';

interface TopBarProps {
  activeTab: TabKey;
  user: User;
  staffUser?: StaffUser | null;
  activeSessions?: ActiveSession[];
  isDatabaseEmpty: boolean;
  seedingData: boolean;
  onLoadSampleData: () => void;
  onSignOut: () => void;
  onOpenMobileMenu: () => void;
  sidebarMode: SidebarMode;
  onCycleDesktopSidebar: () => void;
}

const TAB_TITLES: Record<TabKey, string> = {
  dashboard: 'Dashboard Overview',
  students: 'Student Residency',
  payments: 'Payments & Fee Ledger',
  rooms: 'Room Inventory',
  reports: 'Hostel Reports & Summaries',
  users: 'Staff User Accounts',
};

interface GroupedActiveUser {
  uid: string;
  fullName: string;
  email: string;
  role: StaffRole;
  activeTab: TabKey;
  allTabs: TabKey[];
  tabCount: number;
  lastSeen: Timestamp | null;
  lastSeenMs: number;
}

function getTimestampMillis(ts: Timestamp | null | undefined, fallbackMs: number): number {
  if (!ts) return fallbackMs;
  return typeof ts.toMillis === 'function' ? ts.toMillis() : fallbackMs;
}

function formatLastSeenLabel(lastSeen: Timestamp | null | undefined, nowMs: number): string {
  if (!lastSeen) return 'Active now';
  const tsMs = getTimestampMillis(lastSeen, nowMs);
  const diffSec = Math.max(0, Math.floor((nowMs - tsMs) / 1000));
  if (diffSec < 10) return 'Active now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const mins = Math.floor(diffSec / 60);
  const remSec = diffSec % 60;
  return remSec > 0 ? `${mins}m ${remSec}s ago` : `${mins}m ago`;
}

export function TopBar({
  activeTab,
  user,
  staffUser,
  activeSessions = [],
  isDatabaseEmpty,
  seedingData,
  onLoadSampleData,
  onSignOut,
  onOpenMobileMenu,
  sidebarMode,
  onCycleDesktopSidebar,
}: TopBarProps) {
  const displayName =
    staffUser?.fullName ||
    user.displayName ||
    user.email?.split('@')[0] ||
    'GIS Staff';
  const email = staffUser?.email || user.email || '';
  const roleLabel = staffUser?.role || 'Staff';
  const isViewer = staffUser?.role === 'Viewer';
  const isMasterAdmin = staffUser?.role === 'Master Admin';

  const [presenceOpen, setPresenceOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const presenceContainerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!presenceOpen) return;
    setNowMs(Date.now());
    const timerId = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(timerId);
  }, [presenceOpen]);

  useEffect(() => {
    if (!presenceOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (
        presenceContainerRef.current &&
        !presenceContainerRef.current.contains(e.target as Node)
      ) {
        setPresenceOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setPresenceOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [presenceOpen]);

  const presenceSummary = useMemo(() => {
    const byUid = new Map<string, GroupedActiveUser>();
    const fallbackMs = Date.now();

    for (const session of activeSessions) {
      const ms = getTimestampMillis(session.lastSeen, fallbackMs);
      const existing = byUid.get(session.uid);
      if (!existing) {
        byUid.set(session.uid, {
          uid: session.uid,
          fullName: session.fullName || 'GIS Staff',
          email: session.email || '',
          role: session.role,
          activeTab: session.activeTab,
          allTabs: [session.activeTab],
          tabCount: 1,
          lastSeen: session.lastSeen,
          lastSeenMs: ms,
        });
      } else {
        existing.tabCount += 1;
        if (!existing.allTabs.includes(session.activeTab)) {
          existing.allTabs.push(session.activeTab);
        }
        if (ms >= existing.lastSeenMs) {
          existing.lastSeenMs = ms;
          existing.lastSeen = session.lastSeen;
          existing.activeTab = session.activeTab;
          existing.fullName = session.fullName || existing.fullName;
          existing.role = session.role || existing.role;
        }
      }
    }

    // Ensure the current Master Admin appears immediately even before first snapshot round-trip
    if (isMasterAdmin && !byUid.has(user.uid)) {
      byUid.set(user.uid, {
        uid: user.uid,
        fullName: displayName,
        email,
        role: 'Master Admin',
        activeTab,
        allTabs: [activeTab],
        tabCount: 1,
        lastSeen: null,
        lastSeenMs: fallbackMs,
      });
    }

    const usersList = Array.from(byUid.values()).sort((a, b) => {
      if (a.uid === user.uid && b.uid !== user.uid) return -1;
      if (b.uid === user.uid && a.uid !== user.uid) return 1;
      return b.lastSeenMs - a.lastSeenMs;
    });

    const otherActiveUsers = usersList.filter((u) => u.uid !== user.uid);
    const totalUniqueOnline = usersList.length;
    const totalSessions = Math.max(activeSessions.length, totalUniqueOnline);

    return {
      usersList,
      otherActiveUsers,
      totalUniqueOnline,
      totalSessions,
    };
  }, [activeSessions, isMasterAdmin, user.uid, displayName, email, activeTab]);

  const desktopToggleTitle =
    sidebarMode === 'expanded'
      ? 'Collapse sidebar to icon rail'
      : sidebarMode === 'collapsed'
        ? 'Hide sidebar'
        : 'Show expanded sidebar';

  const DesktopToggleIcon =
    sidebarMode === 'expanded'
      ? PanelLeftClose
      : sidebarMode === 'collapsed'
        ? PanelLeft
        : PanelLeftOpen;

  const hasOtherStaffActive = presenceSummary.otherActiveUsers.length > 0;

  return (
    <div className="shrink-0 print:hidden">
      <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            aria-label="Open navigation menu"
            className="lg:hidden p-2 rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 shrink-0 cursor-pointer"
          >
            <Menu className="w-5 h-5" />
          </button>
          <button
            type="button"
            onClick={onCycleDesktopSidebar}
            title={desktopToggleTitle}
            aria-label={desktopToggleTitle}
            className="hidden lg:inline-flex p-2 rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 shrink-0 cursor-pointer transition-colors"
          >
            <DesktopToggleIcon className="w-5 h-5" />
          </button>
          <div className="flex items-center gap-2 text-sm min-w-0">
            <span className="hidden sm:inline text-slate-500 whitespace-nowrap">
              GIS Nilai Hostel
            </span>
            <span className="hidden sm:inline text-slate-300" aria-hidden="true">
              /
            </span>
            <h1 className="font-display text-base font-semibold text-slate-900 truncate">
              {TAB_TITLES[activeTab]}
            </h1>
          </div>
        </div>

        <div className="flex items-center gap-2.5 sm:gap-3.5 shrink-0">
          {isMasterAdmin && (
            <div ref={presenceContainerRef} className="relative">
              <button
                type="button"
                onClick={() => setPresenceOpen((prev) => !prev)}
                aria-expanded={presenceOpen}
                aria-haspopup="dialog"
                title="View active staff sessions before deploying updates"
                className={`inline-flex items-center gap-2 px-3 py-1.5 text-xs font-semibold rounded-full border transition-colors cursor-pointer whitespace-nowrap ${
                  hasOtherStaffActive
                    ? 'bg-amber-50 border-amber-300 text-amber-900 hover:bg-amber-100'
                    : 'bg-emerald-50 border-emerald-300 text-emerald-900 hover:bg-emerald-100'
                }`}
              >
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${
                    hasOtherStaffActive
                      ? 'bg-amber-500 animate-pulse'
                      : 'bg-emerald-500'
                  }`}
                  aria-hidden="true"
                />
                <span>
                  {hasOtherStaffActive
                    ? `${presenceSummary.totalUniqueOnline} Online · Staff Active`
                    : `${presenceSummary.totalUniqueOnline} Online · Safe to Deploy`}
                </span>
                <ChevronDown
                  className={`w-3.5 h-3.5 transition-transform ${
                    presenceOpen ? 'rotate-180' : ''
                  }`}
                />
              </button>

              {presenceOpen && (
                <div
                  role="dialog"
                  aria-label="Active portal sessions"
                  className="absolute right-0 mt-2 w-80 sm:w-96 bg-white border border-slate-200 rounded-xl shadow-lg z-50 overflow-hidden"
                >
                  <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between gap-2 bg-slate-50/70">
                    <div>
                      <p className="text-xs font-bold text-slate-900">
                        Active Portal Users
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {presenceSummary.totalUniqueOnline}{' '}
                        {presenceSummary.totalUniqueOnline === 1 ? 'user' : 'users'} ·{' '}
                        {presenceSummary.totalSessions}{' '}
                        {presenceSummary.totalSessions === 1 ? 'tab' : 'tabs'} active
                      </p>
                    </div>
                    <span className="text-[11px] font-medium text-slate-400">
                      Live (2m window)
                    </span>
                  </div>

                  <ul className="max-h-72 overflow-y-auto divide-y divide-slate-100">
                    {presenceSummary.usersList.map((activeUser) => {
                      const isSelf = activeUser.uid === user.uid;
                      const tabLabels = activeUser.allTabs
                        .map((t) => TAB_TITLES[t] || t)
                        .join(', ');
                      return (
                        <li
                          key={activeUser.uid}
                          className="px-4 py-2.5 flex items-start justify-between gap-3"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="text-xs font-semibold text-slate-900 truncate">
                                {activeUser.fullName}
                              </span>
                              {isSelf && (
                                <span className="text-[10px] font-medium text-slate-500">
                                  (You)
                                </span>
                              )}
                              <span
                                className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                  activeUser.role === 'Master Admin'
                                    ? 'bg-blue-50 text-blue-900'
                                    : activeUser.role === 'Viewer'
                                      ? 'bg-amber-50 text-amber-800'
                                      : 'bg-slate-100 text-slate-700'
                                }`}
                              >
                                {activeUser.role}
                              </span>
                            </div>
                            <p className="text-[11px] text-slate-500 mt-0.5 truncate">
                              Viewing: <span className="text-slate-700 font-medium">{tabLabels}</span>
                              {activeUser.tabCount > 1
                                ? ` (${activeUser.tabCount} tabs)`
                                : ''}
                            </p>
                          </div>
                          <span className="text-[11px] font-medium text-emerald-700 whitespace-nowrap shrink-0 mt-0.5 tabular-nums">
                            {formatLastSeenLabel(activeUser.lastSeen, nowMs)}
                          </span>
                        </li>
                      );
                    })}
                  </ul>

                  <div
                    className={`px-4 py-2.5 border-t flex items-center gap-2 text-xs font-medium ${
                      hasOtherStaffActive
                        ? 'bg-amber-50 border-amber-200 text-amber-900'
                        : 'bg-emerald-50 border-emerald-200 text-emerald-900'
                    }`}
                  >
                    {hasOtherStaffActive ? (
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                    ) : (
                      <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                    )}
                    <span>
                      {hasOtherStaffActive
                        ? 'Wait before publishing — active staff session(s) in progress'
                        : 'No other staff active — safe to publish updates'}
                    </span>
                  </div>
                </div>
              )}
            </div>
          )}

          {isDatabaseEmpty && !isViewer && (
            <button
              type="button"
              onClick={onLoadSampleData}
              disabled={seedingData}
              className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-white bg-blue-900 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Database className="w-3.5 h-3.5" />
              <span>
                {seedingData ? 'Loading Sample Data...' : 'Load Sample GIS Data'}
              </span>
            </button>
          )}

          <div className="hidden md:flex flex-col items-end text-right min-w-0">
            <span className="text-xs font-semibold text-slate-900 truncate max-w-[220px]">
              {displayName} ·{' '}
              <span className={isViewer ? 'text-amber-700' : 'text-blue-900'}>
                {roleLabel}
              </span>
            </span>
            <span className="text-xs text-slate-500 truncate max-w-[220px]">
              {email}
            </span>
          </div>

          <button
            type="button"
            onClick={onSignOut}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 hover:bg-slate-50 hover:text-slate-900 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <LogOut className="w-3.5 h-3.5 text-slate-500" />
            <span>Sign Out</span>
          </button>
        </div>
      </header>

      {isViewer && (
        <div
          role="status"
          className="bg-amber-50 border-b border-amber-200 px-4 sm:px-6 py-2 flex items-center gap-2 text-xs font-medium text-amber-900"
        >
          <Eye className="w-3.5 h-3.5 text-amber-700 shrink-0" />
          <span>
            Read-Only Viewer Mode — Contact a Master Admin to request editing access
          </span>
        </div>
      )}
    </div>
  );
}
