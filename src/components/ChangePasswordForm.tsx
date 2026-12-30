import React, { useState } from 'react';
import { AuthService } from '../services/api';

interface ChangePasswordFormProps {
  /** Known when the person has just logged in with it */
  currentPassword?: string;
  /** Token to use before the login is saved in the browser */
  token?: string;
  submitLabel?: string;
  onChanged: (token: string) => void;
}

const inputCls = 'w-full bg-white border border-slate-300 rounded-lg px-3 py-2.5 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500';

export const ChangePasswordForm: React.FC<ChangePasswordFormProps> = ({ currentPassword, token, submitLabel = 'Change password', onChanged }) => {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [repeat, setRepeat] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (next.trim().length < 8) return setError('Use at least 8 characters.');
    if (next !== repeat) return setError('The two new passwords are not the same.');
    setSaving(true);
    try {
      const newToken = await AuthService.changePassword(currentPassword ?? current, next, token);
      setCurrent('');
      setNext('');
      setRepeat('');
      onChanged(newToken);
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not change the password. Check the connection and try again.');
    } finally {
      setSaving(false);
    }
  };

  const field = (id: string, label: string, value: string, set: (v: string) => void, autoComplete: string) => (
    <div>
      <label htmlFor={id} className="text-xs font-semibold text-slate-600 block mb-1">{label}</label>
      <input id={id} type="password" autoComplete={autoComplete} value={value} onChange={(e) => set(e.target.value)} className={inputCls} />
    </div>
  );

  return (
    <form onSubmit={submit} className="space-y-3">
      {currentPassword === undefined && field('pw-current', 'Current password', current, setCurrent, 'current-password')}
      {field('pw-new', 'New password (at least 8 characters)', next, setNext, 'new-password')}
      {field('pw-repeat', 'New password again', repeat, setRepeat, 'new-password')}
      {error && <p role="alert" className="text-sm font-medium text-rose-700">{error}</p>}
      <button type="submit" disabled={saving} className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 text-white text-sm font-semibold rounded-xl disabled:opacity-50">
        {saving ? 'Saving...' : submitLabel}
      </button>
    </form>
  );
};
