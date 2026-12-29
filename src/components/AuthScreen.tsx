import { useState, type FormEvent } from 'react';
import { Eye, EyeOff, Lock, ShieldCheck, User } from 'lucide-react';
import { BrandMark } from './BrandMark';
import { apiFetch, setAuthToken } from '../lib/api';
import type { AuthUser } from '../types/erp';

import pressImageUrl from '../assets/images/printing_press_studio_1798203344904.jpg';

const REMEMBER_KEY = 'usprintings_remembered_username';
const PRESS_IMAGE_URL = pressImageUrl;

interface AuthScreenProps {
  setupRequired: boolean;
  companyName: string;
  tagline: string;
  onAuthenticated: (user: AuthUser) => void;
  onRefreshAuthStatus?: () => Promise<void> | void;
}

export function AuthScreen({
  setupRequired,
  companyName,
  tagline,
  onAuthenticated,
  onRefreshAuthStatus,
}: AuthScreenProps) {
  const rememberedUsername = (() => {
    try {
      return localStorage.getItem(REMEMBER_KEY) || '';
    } catch {
      return '';
    }
  })();

  const [username, setUsername] = useState(setupRequired ? 'admin' : rememberedUsername);
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [rememberUsername, setRememberUsername] = useState(Boolean(rememberedUsername) || !setupRequired);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [imageFailed, setImageFailed] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError('');

    if (setupRequired) {
      if (password !== confirmPassword) {
        setError('Passwords do not match.');
        return;
      }
      if (password.length < 6) {
        setError('Password must be at least 6 characters.');
        return;
      }
    }

    setSubmitting(true);
    try {
      if (setupRequired) {
        const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/setup', {
          method: 'POST',
          body: JSON.stringify({
            username: username.trim(),
            full_name: fullName.trim(),
            email: email.trim(),
            password,
          }),
        });
        setAuthToken(res.token);
        try {
          localStorage.setItem(REMEMBER_KEY, username.trim());
        } catch {
          // ignore storage errors
        }
        onAuthenticated(res.user);
      } else {
        const res = await apiFetch<{ token: string; user: AuthUser }>('/api/auth/login', {
          method: 'POST',
          body: JSON.stringify({
            username: username.trim(),
            password,
          }),
        });
        setAuthToken(res.token);
        try {
          if (rememberUsername) {
            localStorage.setItem(REMEMBER_KEY, username.trim());
          } else {
            localStorage.removeItem(REMEMBER_KEY);
          }
        } catch {
          // ignore storage errors
        }
        onAuthenticated(res.user);
      }
    } catch (err) {
      const status = typeof err === 'object' && err !== null && 'status' in err ? Number((err as { status: unknown }).status) : 0;
      if (setupRequired && status === 403) {
        await onRefreshAuthStatus?.();
        setPassword('');
        setConfirmPassword('');
        setError('An administrator account is already configured. Please sign in with your ADMIN_USERNAME and ADMIN_PASSWORD.');
        return;
      }
      setError(err instanceof Error ? err.message : 'Sign-in failed. Please try again.');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen w-full bg-[#F4F7FB] flex items-stretch">
      {/* Left Architectural Offset Press Panel */}
      <div className="hidden lg:flex lg:w-[48%] xl:w-[50%] relative bg-[#0B1F3A] overflow-hidden flex-col justify-between p-12">
        {!imageFailed && (
          <img
            src={PRESS_IMAGE_URL}
            alt="Modern commercial offset printing press at US Printings"
            referrerPolicy="no-referrer"
            onError={() => setImageFailed(true)}
            className="absolute inset-0 w-full h-full object-cover opacity-55"
          />
        )}
        <div
          aria-hidden="true"
          className="absolute inset-0 bg-gradient-to-t from-[#071529]/95 via-[#0B1F3A]/65 to-[#0B1F3A]/75"
        />

        <div className="relative z-10">
          <BrandMark height={46} light tagline={tagline} />
        </div>

        <div className="relative z-10 max-w-lg space-y-5">
          <h1 className="text-3xl xl:text-[38px] font-bold text-white leading-[1.15] tracking-tight text-balance">
            Commercial Printing Press ERP &amp; Ledger Control
          </h1>
          <p className="text-[15px] text-slate-200 leading-relaxed">
            Centralized job order tracking, customer accounts, invoicing, payments, machine registry, and real-time financial reporting backed by an offline-first SQL database.
          </p>
          <div className="pt-4 border-t border-white/15 grid grid-cols-3 gap-6 text-white">
            <div>
              <div className="text-[12px] text-slate-300">Architecture</div>
              <div className="text-[14px] font-semibold mt-0.5">Central SQLite LAN</div>
            </div>
            <div>
              <div className="text-[12px] text-slate-300">Base Currency</div>
              <div className="text-[14px] font-semibold mt-0.5 font-mono">PKR</div>
            </div>
            <div>
              <div className="text-[12px] text-slate-300">Access Control</div>
              <div className="text-[14px] font-semibold mt-0.5">Role-Based Auth</div>
            </div>
          </div>
        </div>
      </div>

      {/* Right Authentication Form Panel */}
      <div className="flex-1 flex flex-col justify-center items-center px-6 py-12 lg:px-14">
        <div className="w-full max-w-[420px]">
          <div className="lg:hidden mb-8">
            <BrandMark height={44} light={false} tagline={tagline} />
          </div>

          <div className="mb-7">
            <p className="text-[12px] font-medium text-[#1D4ED8] mb-1.5">
              {setupRequired ? 'Initial System Setup' : companyName}
            </p>
            <h2 className="text-[26px] font-bold text-[#0F172A] tracking-tight">
              {setupRequired ? 'Create Administrator Account' : 'Sign in to your workspace'}
            </h2>
            <p className="text-[14px] text-slate-500 mt-1.5 leading-relaxed">
              {setupRequired
                ? 'Set up the primary administrator credentials to unlock US Printings ERP. Your database is initialized and ready for live business records.'
                : 'Enter your assigned username and password to access the press management system.'}
            </p>
          </div>

          {error && (
            <div
              role="alert"
              className="mb-5 px-4 py-3 rounded-lg bg-rose-50 border border-rose-200 text-rose-800 text-[13px] font-medium"
            >
              {error}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {setupRequired && (
              <div>
                <label htmlFor="auth-fullname" className="block text-[13px] font-medium text-slate-700 mb-1.5">
                  Full Name
                </label>
                <input
                  id="auth-fullname"
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="e.g. Usman Saleem"
                  className="w-full px-3.5 py-2.5 text-[14px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8] transition-colors"
                />
              </div>
            )}

            <div>
              <label htmlFor="auth-username" className="block text-[13px] font-medium text-slate-700 mb-1.5">
                Username
              </label>
              <div className="relative">
                <User className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="auth-username"
                  type="text"
                  required
                  autoComplete="username"
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                  placeholder="Enter username"
                  className="w-full pl-10 pr-3.5 py-2.5 text-[14px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8] transition-colors"
                />
              </div>
            </div>

            {setupRequired && (
              <div>
                <label htmlFor="auth-email" className="block text-[13px] font-medium text-slate-700 mb-1.5">
                  Email Address <span className="text-slate-400 font-normal">(optional)</span>
                </label>
                <input
                  id="auth-email"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="admin@usprintings.com.pk"
                  className="w-full px-3.5 py-2.5 text-[14px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8] transition-colors"
                />
              </div>
            )}

            <div>
              <label htmlFor="auth-password" className="block text-[13px] font-medium text-slate-700 mb-1.5">
                Password
              </label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="auth-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete={setupRequired ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={setupRequired ? 'Minimum 6 characters' : 'Enter password'}
                  className="w-full pl-10 pr-11 py-2.5 text-[14px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8] transition-colors"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((prev) => !prev)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1.5 text-slate-400 hover:text-slate-700 cursor-pointer rounded"
                >
                  {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
            </div>

            {setupRequired && (
              <div>
                <label htmlFor="auth-confirm-password" className="block text-[13px] font-medium text-slate-700 mb-1.5">
                  Confirm Password
                </label>
                <input
                  id="auth-confirm-password"
                  type={showPassword ? 'text' : 'password'}
                  required
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  placeholder="Re-enter password"
                  className="w-full px-3.5 py-2.5 text-[14px] bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8] transition-colors"
                />
              </div>
            )}

            {!setupRequired && (
              <div className="flex items-center justify-between pt-0.5">
                <label className="flex items-center gap-2 text-[13px] text-slate-600 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={rememberUsername}
                    onChange={(e) => setRememberUsername(e.target.checked)}
                    className="w-4 h-4 rounded border-slate-300 text-[#1D4ED8] focus:ring-[#1D4ED8]"
                  />
                  Remember username
                </label>
                <span className="text-[12px] text-slate-400">Session secured on server</span>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-2.5 px-4 mt-2 bg-[#1D4ED8] hover:bg-[#1E40AF] disabled:bg-blue-400 text-white text-[14px] font-semibold rounded-lg transition-colors cursor-pointer flex items-center justify-center gap-2"
            >
              <ShieldCheck className="w-4 h-4" />
              {submitting
                ? setupRequired
                  ? 'Creating Administrator...'
                  : 'Signing in...'
                : setupRequired
                ? 'Initialize ERP & Sign In'
                : 'Sign In'}
            </button>
          </form>

          {setupRequired && onRefreshAuthStatus && (
            <div className="mt-4 text-center">
              <button
                type="button"
                onClick={() => void onRefreshAuthStatus()}
                className="text-[13px] font-medium text-[#1D4ED8] hover:text-[#1E40AF] cursor-pointer"
              >
                Already configured? Check status &amp; sign in
              </button>
            </div>
          )}

          <p className="text-[12px] text-slate-500 mt-8 pt-5 border-t border-slate-200 leading-relaxed">
            US Printings · Printing Press Management System · Passwords are stored securely with per-user salted scrypt hashing on the central database server.
          </p>
        </div>
      </div>
    </div>
  );
}
