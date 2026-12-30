import React, { useEffect, useRef, useState } from 'react';
import { Lock, LogIn, Mail, ShieldCheck, Trophy, User, UserPlus, X } from 'lucide-react';
import { type AuthUser, loginLocal, loginWithGoogle, registerLocal } from '../api/client';

interface AuthModalProps {
  open: boolean;
  reason?: string | null;
  googleClientId: string;
  onClose: () => void;
  onAuthenticated: (user: AuthUser) => void;
}

declare global {
  interface Window {
    google?: {
      accounts?: {
        id?: {
          initialize: (cfg: {
            client_id: string;
            callback: (resp: { credential?: string }) => void;
          }) => void;
          renderButton: (
            el: HTMLElement,
            opts: Record<string, string | number | boolean>,
          ) => void;
        };
      };
    };
  }
}

function isBareIpHost(): boolean {
  if (typeof window === 'undefined') return false;
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(window.location.hostname);
}

export const AuthModal: React.FC<AuthModalProps> = ({
  open,
  reason,
  googleClientId,
  onClose,
  onAuthenticated,
}) => {
  const [tab, setTab] = useState<'login' | 'register'>('login');
  const [account, setAccount] = useState('');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [gsiReady, setGsiReady] = useState(false);
  const googleBtnRef = useRef<HTMLDivElement | null>(null);

  const canUseGoogle = Boolean(googleClientId) && !isBareIpHost();

  useEffect(() => {
    if (!open || !canUseGoogle) return;
    let cancelled = false;

    const mountButton = () => {
      if (cancelled || !googleBtnRef.current || !window.google?.accounts?.id) return;
      googleBtnRef.current.innerHTML = '';
      window.google.accounts.id.initialize({
        client_id: googleClientId,
        callback: async (resp) => {
          if (!resp.credential) return;
          setError(null);
          setLoading(true);
          try {
            const { user } = await loginWithGoogle(resp.credential);
            onAuthenticated(user);
          } catch (err) {
            setError(err instanceof Error ? err.message : 'Google 登录失败');
          } finally {
            setLoading(false);
          }
        },
      });
      window.google.accounts.id.renderButton(googleBtnRef.current, {
        theme: 'filled_black',
        size: 'large',
        shape: 'pill',
        width: 320,
        text: 'continue_with',
        locale: 'zh_CN',
      });
      setGsiReady(true);
    };

    if (window.google?.accounts?.id) {
      mountButton();
      return;
    }

    const existing = document.querySelector<HTMLScriptElement>('script[data-gsi="1"]');
    if (existing) {
      existing.addEventListener('load', mountButton, { once: true });
      return () => {
        cancelled = true;
      };
    }

    const script = document.createElement('script');
    script.src = 'https://accounts.google.com/gsi/client';
    script.async = true;
    script.defer = true;
    script.dataset.gsi = '1';
    script.onload = mountButton;
    document.head.appendChild(script);
    return () => {
      cancelled = true;
    };
  }, [open, canUseGoogle, googleClientId, onAuthenticated]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (tab === 'login') {
        const { user } = await loginLocal({ account: account.trim(), password });
        onAuthenticated(user);
      } else {
        const { user } = await registerLocal({
          username: username.trim(),
          displayName: displayName.trim() || username.trim(),
          email: email.trim() || undefined,
          password,
        });
        onAuthenticated(user);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请重试');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4">
      <div className="w-full max-w-md rounded-3xl border border-amber-400/40 bg-slate-900 shadow-2xl overflow-hidden text-slate-100">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-white/10 bg-gradient-to-r from-red-950/80 via-slate-900 to-amber-950/60">
          <div className="flex items-center gap-3">
            <div className="h-10 w-10 rounded-xl bg-amber-500/20 border border-amber-400/40 flex items-center justify-center text-amber-300">
              <Trophy className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-lg font-extrabold text-amber-100">长城天梯账号 · 登录 / 注册</h2>
              <p className="text-xs text-amber-200/75">登录后参加不限时天梯挑战，冲击首页 Top 10</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl hover:bg-white/10 text-slate-300 hover:text-white transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-6 space-y-4">
          {reason && (
            <div className="rounded-xl bg-amber-500/15 border border-amber-400/40 px-3.5 py-2.5 text-xs font-semibold text-amber-200">
              {reason}
            </div>
          )}

          {/* Login / Register Tabs */}
          <div className="grid grid-cols-2 gap-1.5 p-1 rounded-2xl bg-slate-950/90 border border-white/10">
            <button
              type="button"
              onClick={() => {
                setTab('login');
                setError(null);
              }}
              className={`flex items-center justify-center gap-1.5 py-2 rounded-xl text-xs font-extrabold transition cursor-pointer ${
                tab === 'login' ? 'bg-amber-400 text-slate-950 shadow' : 'text-slate-300 hover:text-white'
              }`}
            >
              <LogIn className="w-3.5 h-3.5" />
              账号登录
            </button>
            <button
              type="button"
              onClick={() => {
                setTab('register');
                setError(null);
              }}
              className={`flex items-center justify-center gap-1.5 py-2 rounded-xl text-xs font-extrabold transition cursor-pointer ${
                tab === 'register' ? 'bg-teal-500 text-slate-950 shadow' : 'text-slate-300 hover:text-white'
              }`}
            >
              <UserPlus className="w-3.5 h-3.5" />
              注册新账号
            </button>
          </div>

          <form onSubmit={handleSubmit} className="space-y-3">
            {tab === 'login' ? (
              <div>
                <label className="block text-[11px] font-bold text-slate-300 mb-1">用户名或邮箱</label>
                <div className="relative">
                  <User className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    id="pose-login-account"
                    name="account"
                    type="text"
                    required
                    value={account}
                    onChange={(e) => setAccount(e.target.value)}
                    placeholder="输入用户名或邮箱"
                    className="w-full rounded-xl bg-slate-950 border border-white/15 focus:border-amber-400 outline-none pl-9 pr-3 py-2.5 text-sm text-white"
                  />
                </div>
              </div>
            ) : (
              <>
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-300 mb-1">用户名 *</label>
                    <input
                      id="pose-reg-username"
                      name="username"
                      type="text"
                      required
                      minLength={2}
                      maxLength={24}
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                      placeholder="2-24位字符"
                      className="w-full rounded-xl bg-slate-950 border border-white/15 focus:border-teal-400 outline-none px-3 py-2.5 text-sm text-white"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-300 mb-1">榜单昵称</label>
                    <input
                      id="pose-reg-display"
                      name="displayName"
                      type="text"
                      maxLength={24}
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                      placeholder="默认同用户名"
                      className="w-full rounded-xl bg-slate-950 border border-white/15 focus:border-teal-400 outline-none px-3 py-2.5 text-sm text-white"
                    />
                  </div>
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-300 mb-1">邮箱（可选，方便邮箱登录）</label>
                  <div className="relative">
                    <Mail className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      id="pose-reg-email"
                      name="email"
                      type="email"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                      placeholder="example@gmail.com"
                      className="w-full rounded-xl bg-slate-950 border border-white/15 focus:border-teal-400 outline-none pl-9 pr-3 py-2.5 text-sm text-white"
                    />
                  </div>
                </div>
              </>
            )}

            <div>
              <label className="block text-[11px] font-bold text-slate-300 mb-1">密码</label>
              <div className="relative">
                <Lock className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  id="pose-auth-password"
                  name="password"
                  type="password"
                  required
                  minLength={6}
                  maxLength={72}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="至少 6 位密码"
                  className="w-full rounded-xl bg-slate-950 border border-white/15 focus:border-amber-400 outline-none pl-9 pr-3 py-2.5 text-sm text-white"
                />
              </div>
            </div>

            {error && (
              <div className="rounded-xl bg-rose-950/80 border border-rose-500/45 px-3.5 py-2 text-xs text-rose-200 font-medium">
                {error}
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 rounded-2xl bg-gradient-to-r from-red-600 via-amber-500 to-yellow-500 hover:from-red-500 hover:to-yellow-400 disabled:opacity-50 text-slate-950 font-black text-sm shadow-lg transition cursor-pointer"
            >
              {loading ? '正在处理...' : tab === 'login' ? '立即登录' : '注册并自动登录'}
            </button>
          </form>

          {/* Divider + Google (Gmail) One-Click Sign-In */}
          <div className="relative py-1">
            <div className="absolute inset-0 flex items-center">
              <div className="w-full border-t border-white/10" />
            </div>
            <div className="relative flex justify-center text-[11px]">
              <span className="bg-slate-900 px-3 text-slate-400 font-semibold">或使用第三方邮箱一键登录</span>
            </div>
          </div>

          <div className="flex flex-col items-center gap-2">
            {canUseGoogle ? (
              <>
                <div ref={googleBtnRef} className="min-h-[42px] flex items-center justify-center" />
                {!gsiReady && (
                  <span className="text-[11px] text-slate-400">正在加载 Google 登录按钮...</span>
                )}
              </>
            ) : (
              <div className="w-full rounded-xl bg-slate-950/80 border border-white/10 px-3.5 py-2.5 text-[11px] text-slate-400 flex items-start gap-2">
                <ShieldCheck className="w-4 h-4 text-amber-300 shrink-0 mt-0.5" />
                <span>
                  {isBareIpHost()
                    ? 'Google / Gmail 一键登录仅支持域名访问，请打开 dongxu.is-a.dev/pose-rush/ 使用，或直接使用上方本地账号登录。'
                    : 'Google / Gmail 一键登录接口已就绪，在服务器配置 GOOGLE_CLIENT_ID 后即可点亮；当前可直接使用上方本地账号注册登录。'}
                </span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
