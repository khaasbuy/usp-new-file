import { useEffect, useState, type ReactNode } from 'react';
import {
  BarChart3,
  Bell,
  BookOpen,
  ClipboardList,
  DatabaseBackup,
  FileSpreadsheet,
  HelpCircle,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  Printer,
  Receipt,
  Search,
  Settings,
  Shield,
  ShoppingCart,
  Truck,
  UserCog,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import { BrandMark, OfficialLogo } from './BrandMark';
import { Dialog } from './ui/Dialog';
import { apiFetch } from '../lib/api';
import type {
  AuthUser,
  CompanySettings,
  DashboardData,
  GlobalSearchResult,
  NavModuleId,
} from '../types/erp';

interface NavItem {
  id: NavModuleId;
  label: string;
  icon: typeof LayoutDashboard;
  group: 'Overview' | 'Sales & Press' | 'Finance' | 'Team & Supply' | 'System';
  requiresPermission?: string;
  requiresAnyPermission?: string[];
}

const NAV_ITEMS: NavItem[] = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard, group: 'Overview' },

  { id: 'customers', label: 'Customers', icon: Users, group: 'Sales & Press', requiresAnyPermission: ['customers.view', 'customers.manage', 'orders.manage'] },
  { id: 'job-orders', label: 'Job Orders', icon: ClipboardList, group: 'Sales & Press' },
  { id: 'products', label: 'Products & Categories', icon: Package, group: 'Sales & Press' },
  { id: 'machines', label: 'Machine Management', icon: Printer, group: 'Sales & Press' },

  { id: 'invoices', label: 'Invoices', icon: Receipt, group: 'Finance', requiresAnyPermission: ['invoices.manage', 'payments.manage', 'reports.view'] },
  { id: 'payments', label: 'Payments Received', icon: Wallet, group: 'Finance', requiresAnyPermission: ['payments.manage', 'invoices.manage', 'reports.view'] },
  { id: 'customer-ledger', label: 'Customer Ledger', icon: BookOpen, group: 'Finance', requiresAnyPermission: ['payments.manage', 'invoices.manage', 'reports.view'] },
  { id: 'expenses', label: 'Expenses', icon: FileSpreadsheet, group: 'Finance', requiresAnyPermission: ['expenses.manage', 'reports.view'] },
  { id: 'reports', label: 'Reports', icon: BarChart3, group: 'Finance', requiresPermission: 'reports.view' },

  { id: 'purchases', label: 'Purchases', icon: ShoppingCart, group: 'Team & Supply', requiresAnyPermission: ['expenses.manage', 'reports.view'] },
  { id: 'suppliers', label: 'Suppliers', icon: Truck, group: 'Team & Supply', requiresAnyPermission: ['expenses.manage', 'reports.view'] },
  { id: 'employees', label: 'Employees', icon: UserCog, group: 'Team & Supply', requiresAnyPermission: ['employees.manage', 'salaries.view'] },
  {
    id: 'salaries',
    label: 'Salary Management',
    icon: Wallet,
    group: 'Team & Supply',
    requiresPermission: 'salaries.view',
  },

  { id: 'settings', label: 'Settings', icon: Settings, group: 'System', requiresPermission: 'settings.manage' },
  { id: 'backups', label: 'Backup & Restore', icon: DatabaseBackup, group: 'System', requiresPermission: 'backups.manage' },
  { id: 'users', label: 'Users & Permissions', icon: Shield, group: 'System', requiresPermission: 'users.manage' },
];

const NAV_GROUPS: Array<NavItem['group']> = [
  'Overview',
  'Sales & Press',
  'Finance',
  'Team & Supply',
  'System',
];

const MODULE_TITLES: Record<NavModuleId, string> = {
  dashboard: 'Dashboard',
  customers: 'Customers',
  'customer-profile': 'Customer Profile',
  'job-orders': 'Job Orders',
  invoices: 'Invoices',
  payments: 'Payments Received',
  'customer-ledger': 'Customer Ledger',
  products: 'Products & Categories',
  machines: 'Machine Management',
  expenses: 'Expenses',
  purchases: 'Purchases',
  suppliers: 'Suppliers',
  employees: 'Employees',
  salaries: 'Salary Management',
  reports: 'Reports',
  settings: 'Settings',
  backups: 'Backup & Restore',
  users: 'Users & Permissions',
};

const RESULT_TYPE_LABEL: Record<GlobalSearchResult['type'], string> = {
  customer: 'Customer',
  product: 'Product',
  job_order: 'Job Order',
  invoice: 'Invoice',
  machine_slip: 'Machine Slip',
  payment: 'Payment',
};

interface AppShellProps {
  activeModule: NavModuleId;
  onSelectModule: (id: NavModuleId) => void;
  onSelectSearchResult?: (result: GlobalSearchResult) => void;
  user: AuthUser;
  settings: Partial<CompanySettings>;
  notifications: DashboardData['notifications'];
  dbConnected: boolean;
  appVersion: string;
  onLogout: () => void;
  children: ReactNode;
}

export function AppShell({
  activeModule,
  onSelectModule,
  onSelectSearchResult,
  user,
  settings,
  notifications,
  dbConnected,
  appVersion,
  onLogout,
  children,
}: AppShellProps) {
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  // Global Search
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<GlobalSearchResult[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const [liveConnected, setLiveConnected] = useState(dbConnected);

  useEffect(() => {
    setLiveConnected(dbConnected);
  }, [dbConnected]);

  useEffect(() => {
    let active = true;
    const ping = () => {
      fetch('/api/health', { cache: 'no-store' })
        .then((r) => (r.ok ? r.json() : Promise.reject(new Error('offline'))))
        .then((d: { db_connected?: boolean }) => {
          if (active) setLiveConnected(Boolean(d.db_connected));
        })
        .catch(() => {
          if (active) setLiveConnected(false);
        });
    };
    const id = setInterval(ping, 30_000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);

  useEffect(() => {
    const q = searchQuery.trim();
    if (q.length < 2) {
      setSearchResults([]);
      return;
    }
    setSearching(true);
    const t = setTimeout(() => {
      apiFetch<{ results: GlobalSearchResult[] }>(`/api/search?q=${encodeURIComponent(q)}`)
        .then((res) => setSearchResults(res.results || []))
        .catch(() => setSearchResults([]))
        .finally(() => setSearching(false));
    }, 240);
    return () => clearTimeout(t);
  }, [searchQuery]);

  const hasPerm = (code: string) =>
    user.role_name === 'Administrator' || user.permissions.includes(code);

  const visibleNavItems = NAV_ITEMS.filter((item) => {
    if (item.requiresPermission && !hasPerm(item.requiresPermission)) return false;
    if (item.requiresAnyPermission && !item.requiresAnyPermission.some(hasPerm)) return false;
    return true;
  });

  const initials =
    user.full_name
      .split(' ')
      .filter(Boolean)
      .slice(0, 2)
      .map((s) => s[0]?.toUpperCase() || '')
      .join('') || 'US';

  function handleNavClick(id: NavModuleId) {
    onSelectModule(id);
    setMobileMenuOpen(false);
  }

  function handleResultClick(r: GlobalSearchResult) {
    setSearchOpen(false);
    setMobileSearchOpen(false);
    setSearchQuery('');
    setSearchResults([]);
    onSelectSearchResult?.(r);
  }

  const searchDropdown = searchOpen && searchQuery.trim().length >= 2 && (
    <div className="absolute left-0 right-0 top-[calc(100%+6px)] bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden z-50 max-h-[360px] overflow-y-auto erp-scroll">
      <div className="px-3.5 py-2 border-b border-slate-100 bg-slate-50/80 flex items-center justify-between text-[11.5px] text-slate-500">
        <span>
          {searching
            ? 'Searching...'
            : `${searchResults.length} match${searchResults.length === 1 ? '' : 'es'}`}
        </span>
        <button
          type="button"
          onClick={() => setSearchOpen(false)}
          className="hover:text-slate-800 cursor-pointer font-medium"
        >
          Close
        </button>
      </div>
      {searchResults.length === 0 && !searching ? (
        <div className="px-4 py-6 text-center text-[13px] text-slate-500">
          No matching records found.
        </div>
      ) : (
        <div className="divide-y divide-slate-100">
          {searchResults.map((r) => (
            <button
              key={`${r.type}-${r.id}`}
              type="button"
              onClick={() => handleResultClick(r)}
              className="w-full text-left px-3.5 py-2.5 hover:bg-blue-50/60 flex items-center justify-between gap-3 cursor-pointer transition-colors"
            >
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-[12px] font-semibold text-[#1D4ED8] shrink-0">
                    {r.ref}
                  </span>
                  <span className="text-[13px] font-medium text-slate-900 truncate">
                    {r.title}
                  </span>
                </div>
                <div className="text-[11.5px] text-slate-500 truncate mt-0.5">{r.subtitle}</div>
              </div>
              <div className="text-right shrink-0">
                <div className="text-[11px] font-semibold text-slate-600">
                  {RESULT_TYPE_LABEL[r.type]}
                </div>
                {r.meta && (
                  <div className="text-[10.5px] text-slate-400 font-mono">{r.meta}</div>
                )}
              </div>
            </button>
          ))}
        </div>
      )}
    </div>
  );

  const sidebarContent = (
    <div className="flex flex-col h-full bg-[#0B1F3A] text-slate-200 select-none">
      <div className="px-4 py-3.5 border-b border-white/10 flex items-center justify-between gap-2 shrink-0">
        <BrandMark
          height={36}
          light
          tagline={settings.tagline || 'Customized Printing Solutions'}
        />
        <button
          type="button"
          onClick={() => setMobileMenuOpen(false)}
          aria-label="Close navigation menu"
          className="lg:hidden p-1.5 rounded-lg text-slate-300 hover:text-white hover:bg-white/10 cursor-pointer transition-colors"
        >
          <X className="w-5 h-5" />
        </button>
      </div>

      <nav
        aria-label="Main navigation"
        className="flex-1 overflow-y-auto erp-scroll-dark px-3 py-3 space-y-4"
      >
        {NAV_GROUPS.map((group) => {
          const items = visibleNavItems.filter((it) => it.group === group);
          if (items.length === 0) return null;
          return (
            <div key={group} className="space-y-0.5">
              {group !== 'Overview' && (
                <div className="px-3 pb-1 text-[10.5px] font-semibold tracking-wider uppercase text-slate-400/80">
                  {group}
                </div>
              )}
              {items.map((item) => {
                const Icon = item.icon;
                const isActive =
                  activeModule === item.id ||
                  (item.id === 'customers' && activeModule === 'customer-profile');
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => handleNavClick(item.id)}
                    aria-current={isActive ? 'page' : undefined}
                    className={`w-full flex items-center gap-3 px-3 py-2 lg:py-1.5 rounded-lg text-[13.5px] font-medium transition-colors cursor-pointer text-left ${
                      isActive
                        ? 'bg-[#1D4ED8] text-white shadow-sm'
                        : 'text-slate-300 hover:text-white hover:bg-white/[0.08]'
                    }`}
                  >
                    <Icon className="w-[17px] h-[17px] shrink-0 opacity-95" />
                    <span className="truncate whitespace-nowrap">{item.label}</span>
                  </button>
                );
              })}
            </div>
          );
        })}
      </nav>

      <div className="px-4 py-3.5 border-t border-white/10 text-[12px] text-slate-400 shrink-0 bg-[#08172C]">
        <div className="font-semibold text-slate-100 truncate">
          {settings.company_name || 'US PRINTINGS'}
        </div>
        <div className="mt-0.5 truncate text-[11.5px]">
          Central ERP · {settings.currency || 'PKR'}
        </div>
      </div>
    </div>
  );

  return (
    <div className="min-h-screen h-[100dvh] w-full flex overflow-hidden bg-[#F3F6FA]">
      {/* Desktop Navy Sidebar */}
      <aside className="hidden lg:block w-[252px] shrink-0 h-full border-r border-[#061224]">
        {sidebarContent}
      </aside>

      {/* Mobile & Tablet Drawer Sidebar */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-[#061224]/60 backdrop-blur-[1px]"
            onClick={() => setMobileMenuOpen(false)}
          />
          <aside className="relative z-10 w-[272px] max-w-[84vw] h-full shadow-2xl">
            {sidebarContent}
          </aside>
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0 h-full">
        {/* Top Navigation Bar */}
        <header className="shrink-0 bg-white border-b border-slate-200/90 px-3 sm:px-4 lg:px-6 relative z-30">
          <div className="h-[58px] sm:h-[60px] flex items-center justify-between gap-2 sm:gap-3">
            <div className="flex items-center gap-2 sm:gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                aria-label="Open navigation menu"
                className="lg:hidden p-2 -ml-1 rounded-lg text-slate-700 hover:bg-slate-100 cursor-pointer transition-colors shrink-0"
              >
                <Menu className="w-5 h-5" />
              </button>
              <OfficialLogo className="hidden sm:block lg:hidden h-6 w-auto" />
              <span aria-hidden="true" className="hidden sm:block lg:hidden h-5 w-px bg-slate-200 shrink-0" />
              <h1 className="text-[15.5px] sm:text-[16.5px] font-semibold text-slate-900 truncate whitespace-nowrap tracking-tight">
                {MODULE_TITLES[activeModule]}
              </h1>
            </div>

            {/* Desktop/Tablet Global Search */}
            <div className="relative flex-1 max-w-md hidden sm:block">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onFocus={() => setSearchOpen(true)}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setSearchOpen(true);
                }}
                aria-label="Global search"
                placeholder="Search customer, JO#, invoice#, slip#, receipt#, product..."
                className="w-full pl-9 pr-3 py-1.5 text-[13px] bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
              />
              {searchDropdown}
            </div>

            <div className="flex items-center gap-0.5 sm:gap-1.5 shrink-0">
              {/* Mobile Search Toggle */}
              <button
                type="button"
                onClick={() => {
                  setMobileSearchOpen((o) => !o);
                  setNotifOpen(false);
                }}
                aria-label="Toggle search"
                className="sm:hidden p-2 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <Search className="w-[18px] h-[18px]" />
              </button>

              {/* Notifications */}
              <div className="relative">
                <button
                  type="button"
                  onClick={() => setNotifOpen((o) => !o)}
                  aria-label="View notifications"
                  className="relative p-2 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  <Bell className="w-[18px] h-[18px]" />
                  {notifications.length > 0 && (
                    <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-rose-600 ring-2 ring-white" />
                  )}
                </button>
                {notifOpen && (
                  <div className="fixed sm:absolute right-3 sm:right-0 top-[62px] sm:top-[calc(100%+8px)] w-[320px] max-w-[calc(100vw-24px)] bg-white border border-slate-200 rounded-xl shadow-xl overflow-hidden z-50">
                    <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between bg-slate-50/70">
                      <span className="text-[13px] font-semibold text-slate-900">
                        Notifications ({notifications.length})
                      </span>
                      <button
                        type="button"
                        onClick={() => setNotifOpen(false)}
                        className="text-[12px] text-slate-500 hover:text-slate-800 cursor-pointer font-medium"
                      >
                        Close
                      </button>
                    </div>
                    <div className="divide-y divide-slate-100 max-h-[300px] overflow-y-auto erp-scroll">
                      {notifications.length === 0 ? (
                        <div className="px-4 py-6 text-center text-[13px] text-slate-500">
                          No active alerts right now.
                        </div>
                      ) : (
                        notifications.map((n) => (
                          <div key={n.id} className="px-4 py-3 hover:bg-slate-50">
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[13px] font-medium text-slate-900 truncate">
                                {n.title}
                              </span>
                              <span
                                className={`text-[11px] font-semibold shrink-0 ${
                                  n.severity === 'urgent'
                                    ? 'text-rose-700'
                                    : n.severity === 'warning'
                                    ? 'text-amber-700'
                                    : 'text-blue-700'
                                }`}
                              >
                                {n.severity === 'urgent'
                                  ? 'Urgent'
                                  : n.severity === 'warning'
                                  ? 'Action'
                                  : 'Info'}
                              </span>
                            </div>
                            <p className="text-[12px] text-slate-500 mt-0.5 leading-snug">
                              {n.detail}
                            </p>
                          </div>
                        ))
                      )}
                    </div>
                  </div>
                )}
              </div>

              {hasPerm('settings.manage') && (
                <button
                  type="button"
                  onClick={() => onSelectModule('settings')}
                  aria-label="Open settings"
                  className="hidden sm:inline-flex p-2 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  <Settings className="w-[18px] h-[18px]" />
                </button>
              )}

              <button
                type="button"
                onClick={() => setHelpOpen(true)}
                aria-label="Open help guide"
                className="hidden sm:inline-flex p-2 rounded-lg text-slate-600 hover:text-slate-900 hover:bg-slate-100 transition-colors cursor-pointer"
              >
                <HelpCircle className="w-[18px] h-[18px]" />
              </button>

              <div className="h-6 w-px bg-slate-200 mx-1 hidden md:block" aria-hidden="true" />

              <div className="hidden md:flex items-center gap-2.5 pr-1">
                <div className="w-8 h-8 rounded-full bg-[#0B1F3A] text-white text-[12px] font-semibold flex items-center justify-center shrink-0 ring-2 ring-slate-100">
                  {initials}
                </div>
                <div className="leading-tight">
                  <div className="text-[13px] font-semibold text-slate-900 whitespace-nowrap">
                    {user.full_name}
                  </div>
                  <div className="text-[11px] text-slate-500 whitespace-nowrap">
                    {user.role_name}
                  </div>
                </div>
              </div>

              <button
                type="button"
                onClick={onLogout}
                aria-label="Sign out"
                className="flex items-center gap-1.5 px-2 sm:px-3 py-1.5 text-[13px] font-medium text-slate-700 hover:text-rose-700 hover:bg-rose-50 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <LogOut className="w-4 h-4" />
                <span className="hidden md:inline">Logout</span>
              </button>
            </div>
          </div>

          {/* Expandable Mobile Global Search Bar */}
          {mobileSearchOpen && (
            <div className="sm:hidden pb-3 pt-0.5 relative">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="search"
                  autoFocus
                  value={searchQuery}
                  onFocus={() => setSearchOpen(true)}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setSearchOpen(true);
                  }}
                  aria-label="Mobile global search"
                  placeholder="Search customer, JO#, invoice#, slip#..."
                  className="w-full pl-9 pr-3 py-2 text-[13.5px] bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
                />
                {searchDropdown}
              </div>
            </div>
          )}
        </header>

        {/* Scrollable Workspace Content */}
        <main
          className="flex-1 overflow-y-auto erp-scroll p-3 sm:p-4 lg:p-6 min-w-0"
          onClick={() => {
            if (notifOpen) setNotifOpen(false);
            if (searchOpen) setSearchOpen(false);
          }}
        >
          {children}
        </main>

        {/* Compact Bottom Status Bar */}
        <footer className="h-[34px] shrink-0 bg-white border-t border-slate-200 px-3 sm:px-4 lg:px-6 flex items-center justify-between gap-3 text-[11.5px] sm:text-[12px] text-slate-500">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0 truncate">
            <span className="font-medium text-slate-700 whitespace-nowrap truncate">
              Server: {liveConnected ? 'Connected (SQLite LAN Host)' : 'Reconnecting...'}
            </span>
            <span aria-hidden="true" className="text-slate-300 hidden sm:inline">·</span>
            <span className="truncate hidden sm:inline">
              User: {user.username} ({user.role_name})
            </span>
          </div>
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            <span className="font-mono">v{appVersion}</span>
            <span aria-hidden="true" className="text-slate-300 hidden sm:inline">·</span>
            <span
              className={`hidden sm:inline font-medium ${
                liveConnected ? 'text-emerald-700' : 'text-amber-700'
              }`}
            >
              {liveConnected ? 'System Ready' : 'Auto-Retrying'}
            </span>
          </div>
        </footer>
      </div>

      <Dialog
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        title="US Printings ERP — Quick Guide"
        description="Printing Press Management System (Production Release v3.0)"
      >
        <div className="space-y-4 text-[13.5px] text-slate-700 leading-relaxed">
          <div className="pb-3 border-b border-slate-200 flex items-center justify-between gap-3">
            <OfficialLogo className="h-9 w-auto" />
            <span className="text-[11.5px] font-mono text-slate-500 shrink-0">v{appVersion}</span>
          </div>
          <div>
            <h3 className="font-semibold text-slate-900 mb-1">First-Time Setup (4 Steps)</h3>
            <p>
              1. Verify company name, phone, and currency in <strong>Settings</strong>. 2. Add printing presses and standard products under <strong>Machines</strong> and <strong>Products</strong>. 3. Add your clients under <strong>Customers</strong>. 4. Start creating Job Orders, thermal Machine Slips, Invoices, and Payments.
            </p>
          </div>
          <div>
            <h3 className="font-semibold text-slate-900 mb-1">Core Printing Workflow</h3>
            <p>
              Customer → Multi-item Job Order → Send to Machine (generates compact thermal-ready Machine Slip with zero pricing) → Create Invoice (duplicate-guarded) → Record Payment → Authoritative Customer Ledger.
            </p>
          </div>
          <div>
            <h3 className="font-semibold text-slate-900 mb-1">Global Search</h3>
            <p>
              Use the top search bar from any screen (including mobile) to jump directly to Customers, Job Orders, Invoices, Machine Slips, Payment Receipts, or Products.
            </p>
          </div>
          <div>
            <h3 className="font-semibold text-slate-900 mb-1">Compact Thermal Machine Slips</h3>
            <p>
              Machine Production Slips automatically format to 80mm thermal roll width with exact auto-fitted height, high-contrast black print, and zero prices, rates, totals, balances, or payment details.
            </p>
          </div>
          <div className="pt-2 flex justify-end">
            <button
              type="button"
              onClick={() => setHelpOpen(false)}
              className="px-4 py-2 bg-[#1D4ED8] hover:bg-[#1E40AF] text-white text-[13px] font-medium rounded-lg cursor-pointer"
            >
              Got it
            </button>
          </div>
        </div>
      </Dialog>
    </div>
  );
}
