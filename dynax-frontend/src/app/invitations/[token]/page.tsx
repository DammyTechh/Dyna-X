'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Loader2, Lock, CheckCircle2 } from 'lucide-react';
import { Logo } from '@/components/brand/Logo';
import { tokenStore } from '@/lib/api';
import { useInvitation, useAcceptInvitation } from '@/hooks/useApi';

export default function InvitationPage({ params }: { params: { token: string } }) {
  const { token } = params;
  const router = useRouter();
  const { data, isLoading, error } = useInvitation(token);
  const accept = useAcceptInvitation();
  const isLoggedIn = !!tokenStore.getAccess?.();
  const redirectTarget = `/invitations/${token}`;

  if (isLoading) {
    return (
      <div className="h-screen bg-slate-900 flex items-center justify-center">
        <Loader2 className="w-8 h-8 animate-spin text-blue-400" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="h-screen bg-slate-900 flex items-center justify-center px-6">
        <div className="text-center max-w-sm">
          <Lock className="w-10 h-10 text-slate-600 mx-auto mb-3" />
          <h1 className="text-white font-semibold mb-1">Invitation unavailable</h1>
          <p className="text-slate-400 text-sm">This invitation is invalid, already used, or has expired.</p>
        </div>
      </div>
    );
  }

  const { invitation, device, inviter_name } = data;
  const deviceType = typeof device.device_type === 'string' ? device.device_type : '';
  const bodyRegion = typeof device.body_region === 'string' ? device.body_region : '';
  const caseName = deviceType ? `${deviceType}${bodyRegion ? ' — ' + bodyRegion : ''}` : 'a DynaX case';
  const alreadyAccepted = !!invitation.accepted_at;

  const handleAccept = async () => {
    try {
      const share = await accept.mutateAsync(token);
      router.push(`/share/${share.token}`);
    } catch {
      /* surfaced via mutation error state */
    }
  };

  return (
    <div className="h-screen bg-slate-900 flex items-center justify-center px-6">
      <div className="w-full max-w-sm text-center">
        <Logo asLink={false} size={30} light />
        <h1 className="text-white font-semibold text-lg mt-4 mb-1">
          {inviter_name || 'A colleague'} invited you to collaborate
        </h1>
        <p className="text-slate-400 text-sm mb-6">on {caseName}</p>

        {alreadyAccepted ? (
          <div className="flex items-center justify-center gap-2 text-emerald-400 text-sm">
            <CheckCircle2 className="w-4 h-4" /> This invitation has already been accepted.
          </div>
        ) : !isLoggedIn ? (
          <div className="flex items-center justify-center gap-2">
            <Link
              href={`/auth/login?redirect=${encodeURIComponent(redirectTarget)}`}
              className="px-4 py-2 rounded-lg text-sm font-semibold bg-blue-600 hover:bg-blue-700 text-white transition-colors"
            >
              Sign In
            </Link>
            <Link
              href={`/auth/register?redirect=${encodeURIComponent(redirectTarget)}`}
              className="px-4 py-2 rounded-lg text-sm font-semibold bg-slate-800 hover:bg-slate-700 text-slate-200 transition-colors"
            >
              Create Account
            </Link>
          </div>
        ) : (
          <button
            onClick={handleAccept}
            disabled={accept.isPending}
            className="px-5 py-2.5 rounded-lg text-sm font-semibold bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-700 text-white transition-colors inline-flex items-center gap-2"
          >
            {accept.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
            Accept invitation
          </button>
        )}
        {accept.isError && (
          <p className="text-xs text-red-400 mt-3">Could not accept this invitation. It may have expired.</p>
        )}
      </div>
    </div>
  );
}
