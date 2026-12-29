import { useCallback, useEffect, useState } from 'react';
import { AppShell } from './components/AppShell';
import { AuthScreen } from './components/AuthScreen';
import { BackupsView, UsersPermissionsView } from './components/BackupUsersViews';
import { CustomerProfileView } from './components/CustomerProfileView';
import { CustomersView } from './components/CustomersView';
import { DashboardView } from './components/DashboardView';
import {
  EmployeesView,
  ExpensesView,
  SuppliersAndPurchasesView,
} from './components/ErpOperationsViews';
import { ReportsView } from './components/ReportsView';
import {
  CustomerLedgerView,
  InvoicesView,
  PaymentsView,
} from './components/InvoicesPaymentsView';
import { JobOrdersView } from './components/JobOrdersView';
import { MachinesView, ProductsView } from './components/MachinesProductsView';
import { PrintRoot } from './components/PrintRoot';
import { SettingsView } from './components/SettingsView';
import { apiFetch, setAuthToken, setUnauthorizedHandler } from './lib/api';
import type {
  AuthUser,
  CompanySettings,
  DashboardData,
  GlobalSearchResult,
  NavModuleId,
} from './types/erp';

const DEFAULT_SETTINGS: CompanySettings = {
  company_name: 'US PRINTINGS',
  tagline: 'Customized Printing Solutions',
  logo_url: '',
  address: '',
  phone: '',
  whatsapp: '',
  email: '',
  ntn_number: '',
  invoice_footer: '',
  currency: 'PKR',
  date_format: 'DD MMM YYYY',
  prefix_customer: 'CUST',
  prefix_job_order: 'JO',
  prefix_invoice: 'INV',
  prefix_payment: 'REC',
  prefix_expense: 'EXP',
  prefix_purchase: 'PO',
  prefix_machine_slip: 'MS',
  prefix_adjustment: 'ADJ',
  prefix_supplier_payment: 'SPY',
  theme: 'light',
  default_printer: '',
  db_mode: 'SQLite Central Service (LAN-Ready)',
  lan_server_port: '3000',
};

interface AuthStatus {
  setupRequired: boolean;
  hasUsers: boolean;
  companyName: string;
  tagline: string;
  currency: string;
}

export default function App() {
  const [authStatus, setAuthStatus] = useState<AuthStatus | null>(null);
  const [user, setUser] = useState<AuthUser | null>(null);
  const [activeModule, setActiveModule] = useState<NavModuleId>('dashboard');
  const [selectedCustomerId, setSelectedCustomerId] = useState<number | null>(null);
  const [deepLinkOrderId, setDeepLinkOrderId] = useState<number | null>(null);
  const [deepLinkSlipId, setDeepLinkSlipId] = useState<number | null>(null);
  const [deepLinkInvoiceId, setDeepLinkInvoiceId] = useState<number | null>(null);
  const [settings, setSettings] = useState<CompanySettings>(DEFAULT_SETTINGS);
  const [dashboard, setDashboard] = useState<DashboardData | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(false);
  const [dbConnected, setDbConnected] = useState(true);
  const [appVersion, setAppVersion] = useState('3.0.0');
  const [toast, setToast] = useState<{ message: string; tone: 'success' | 'error' } | null>(null);

  const [triggers, setTriggers] = useState({
    customer: 0,
    order: 0,
    invoice: 0,
    payment: 0,
    expense: 0,
    employee: 0,
  });

  const showToast = useCallback((message: string, tone: 'success' | 'error' = 'success') => {
    setToast({ message, tone });
  }, []);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), 3500);
    return () => clearTimeout(t);
  }, [toast]);

  const refreshAuthStatus = useCallback(async () => {
    try {
      const [status, health] = await Promise.all([
        apiFetch<AuthStatus>('/api/auth/status'),
        apiFetch<{ ok: boolean; db_connected: boolean; app_version: string }>('/api/health'),
      ]);
      setAuthStatus(status);
      setDbConnected(health.db_connected);
      setAppVersion(health.app_version || '3.0.0');
    } catch {
      setDbConnected(false);
      setAuthStatus({
        setupRequired: false,
        hasUsers: true,
        companyName: 'US PRINTINGS',
        tagline: 'Customized Printing Solutions',
        currency: 'PKR',
      });
    }
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthToken(null);
      setUser(null);
      void refreshAuthStatus();
    });
    void refreshAuthStatus();
  }, [refreshAuthStatus]);

  const loadWorkspaceData = useCallback(async () => {
    setDashboardLoading(true);
    try {
      const [dashRes, settingsRes] = await Promise.all([
        apiFetch<DashboardData>('/api/dashboard'),
        apiFetch<{ settings: CompanySettings }>('/api/settings'),
      ]);
      setDashboard(dashRes);
      setSettings((prev) => ({ ...prev, ...settingsRes.settings }));
      setDbConnected(true);
    } catch (err) {
      showToast(err instanceof Error ? err.message : 'Unable to load workspace data', 'error');
    } finally {
      setDashboardLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    if (user) {
      void loadWorkspaceData();
    }
  }, [user, loadWorkspaceData]);

  async function handleLogout() {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST' });
    } catch {
      // ignore logout network errors
    }
    setAuthToken(null);
    setUser(null);
    setActiveModule('dashboard');
    await refreshAuthStatus();
  }

  function handleOpenProfile(customerId: number) {
    setSelectedCustomerId(customerId);
    setActiveModule('customer-profile');
  }

  function handleOpenOrder(orderId: number) {
    setDeepLinkOrderId(orderId);
    setActiveModule('job-orders');
  }

  function handleOpenSlip(slipId: number) {
    setDeepLinkSlipId(slipId);
    setActiveModule('job-orders');
  }

  function handleOpenInvoice(invoiceId: number) {
    setDeepLinkInvoiceId(invoiceId);
    setActiveModule('invoices');
  }

  function handleSearchResult(r: GlobalSearchResult) {
    switch (r.type) {
      case 'customer':
        handleOpenProfile(r.id);
        break;
      case 'job_order':
        handleOpenOrder(r.id);
        break;
      case 'invoice':
        handleOpenInvoice(r.id);
        break;
      case 'machine_slip':
        handleOpenSlip(r.id);
        break;
      case 'payment':
        setActiveModule('payments');
        break;
      case 'product':
        setActiveModule('products');
        break;
    }
  }

  function handleQuickAction(
    action: 'add-customer' | 'new-order' | 'new-invoice' | 'record-payment' | 'add-expense' | 'add-employee'
  ) {
    switch (action) {
      case 'add-customer':
        setActiveModule('customers');
        setTriggers((p) => ({ ...p, customer: p.customer + 1 }));
        break;
      case 'new-order':
        setActiveModule('job-orders');
        setTriggers((p) => ({ ...p, order: p.order + 1 }));
        break;
      case 'new-invoice':
        setActiveModule('invoices');
        setTriggers((p) => ({ ...p, invoice: p.invoice + 1 }));
        break;
      case 'record-payment':
        setActiveModule('payments');
        setTriggers((p) => ({ ...p, payment: p.payment + 1 }));
        break;
      case 'add-expense':
        setActiveModule('expenses');
        setTriggers((p) => ({ ...p, expense: p.expense + 1 }));
        break;
      case 'add-employee':
        setActiveModule('employees');
        setTriggers((p) => ({ ...p, employee: p.employee + 1 }));
        break;
    }
  }

  const canViewSalaries =
    Boolean(user) &&
    (user!.role_name === 'Administrator' || user!.permissions.includes('salaries.view'));

  if (!authStatus) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F4F7FB]">
        <div className="text-[14px] text-slate-600 font-medium">Loading US Printings ERP...</div>
      </div>
    );
  }

  if (!user) {
    return (
      <AuthScreen
        setupRequired={authStatus.setupRequired}
        companyName={authStatus.companyName}
        tagline={authStatus.tagline}
        onRefreshAuthStatus={refreshAuthStatus}
        onAuthenticated={(authenticatedUser) => {
          setUser(authenticatedUser);
          setActiveModule('dashboard');
        }}
      />
    );
  }

  return (
    <>
      <AppShell
        activeModule={activeModule}
        onSelectModule={(mod) => setActiveModule(mod)}
        onSelectSearchResult={handleSearchResult}
        user={user}
        settings={settings}
        notifications={dashboard?.notifications || []}
        dbConnected={dbConnected}
        appVersion={appVersion}
        onLogout={handleLogout}
      >
        {activeModule === 'dashboard' && (
          <DashboardView
            data={dashboard}
            loading={dashboardLoading}
            settings={settings}
            onNavigate={setActiveModule}
            onQuickAction={handleQuickAction}
          />
        )}

        {activeModule === 'customers' && (
          <CustomersView
            settings={settings}
            onOpenProfile={handleOpenProfile}
            onDataChanged={loadWorkspaceData}
            openAddTrigger={triggers.customer}
            onToast={showToast}
          />
        )}

        {activeModule === 'customer-profile' && selectedCustomerId !== null && (
          <CustomerProfileView
            customerId={selectedCustomerId}
            settings={settings}
            onBack={() => setActiveModule('customers')}
            onToast={showToast}
            onOpenOrder={handleOpenOrder}
            onOpenInvoice={handleOpenInvoice}
          />
        )}

        {activeModule === 'job-orders' && (
          <JobOrdersView
            settings={settings}
            onDataChanged={loadWorkspaceData}
            onToast={showToast}
            openAddTrigger={triggers.order}
            initialOrderId={deepLinkOrderId}
            initialSlipId={deepLinkSlipId}
            onClearDeepLink={() => {
              setDeepLinkOrderId(null);
              setDeepLinkSlipId(null);
            }}
            onOpenInvoice={handleOpenInvoice}
          />
        )}

        {activeModule === 'invoices' && (
          <InvoicesView
            settings={settings}
            onDataChanged={loadWorkspaceData}
            onToast={showToast}
            openAddTrigger={triggers.invoice}
            initialInvoiceId={deepLinkInvoiceId}
            onClearDeepLink={() => setDeepLinkInvoiceId(null)}
          />
        )}

        {activeModule === 'payments' && (
          <PaymentsView
            settings={settings}
            onDataChanged={loadWorkspaceData}
            onToast={showToast}
            openAddTrigger={triggers.payment}
          />
        )}

        {activeModule === 'customer-ledger' && (
          <CustomerLedgerView
            settings={settings}
            onToast={showToast}
            onDataChanged={loadWorkspaceData}
          />
        )}

        {activeModule === 'products' && (
          <ProductsView settings={settings} onToast={showToast} />
        )}

        {activeModule === 'machines' && (
          <MachinesView settings={settings} onToast={showToast} onOpenOrder={handleOpenOrder} />
        )}

        {activeModule === 'expenses' && (
          <ExpensesView
            settings={settings}
            onDataChanged={loadWorkspaceData}
            onToast={showToast}
            openAddTrigger={triggers.expense}
          />
        )}

        {activeModule === 'purchases' && (
          <SuppliersAndPurchasesView mode="purchases" settings={settings} onToast={showToast} onDataChanged={loadWorkspaceData} />
        )}

        {activeModule === 'suppliers' && (
          <SuppliersAndPurchasesView mode="suppliers" settings={settings} onToast={showToast} onDataChanged={loadWorkspaceData} />
        )}

        {activeModule === 'employees' && (
          <EmployeesView
            mode="employees"
            settings={settings}
            onToast={showToast}
            openAddTrigger={triggers.employee}
            canViewSalaries={canViewSalaries}
          />
        )}

        {activeModule === 'salaries' && (
          <EmployeesView
            mode="salaries"
            settings={settings}
            onToast={showToast}
            canViewSalaries={canViewSalaries}
          />
        )}

        {activeModule === 'reports' && (
          <ReportsView
            dashboard={dashboard}
            settings={settings}
            onToast={showToast}
            onOpenInvoice={handleOpenInvoice}
            onOpenCustomer={handleOpenProfile}
          />
        )}

        {activeModule === 'settings' && (
          <SettingsView
            settings={settings}
            onSettingsSaved={(updated) => setSettings(updated)}
            onToast={showToast}
          />
        )}

        {activeModule === 'backups' && (
          <BackupsView onToast={showToast} onDataChanged={() => void loadWorkspaceData()} />
        )}

        {activeModule === 'users' && (
          <UsersPermissionsView currentUser={user} onToast={showToast} />
        )}
      </AppShell>

      {/* Non-blocking Toast Banner */}
      {toast && (
        <div
          role="status"
          aria-live="polite"
          className={`fixed bottom-12 right-5 z-[60] px-4 py-2.5 rounded-lg shadow-lg border text-[13px] font-medium transition-opacity ${
            toast.tone === 'error'
              ? 'bg-rose-900 text-white border-rose-800'
              : 'bg-[#0B1F3A] text-white border-[#112C52]'
          }`}
        >
          {toast.message}
        </div>
      )}

      <PrintRoot />
    </>
  );
}
