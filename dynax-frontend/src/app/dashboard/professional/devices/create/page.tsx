'use client';

import Link from 'next/link';
import { ArrowRight, Boxes, Clock } from 'lucide-react';

import { DashboardLayout } from '@/components/layout/DashboardLayout';
import { DEVICE_TYPES } from '@/lib/deviceTypes';

export default function CreateDevicePage() {
  return (
    <DashboardLayout>
      <div className="mx-auto max-w-6xl p-4 md:p-8">
        <div className="mb-6 border-b border-slate-200 pb-5">
          <h1 className="text-2xl font-semibold text-slate-950">Create a Device</h1>
          <p className="mt-1 text-sm text-slate-500">Choose a device type to begin fabrication.</p>
        </div>

        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {DEVICE_TYPES.map((device) => {
            const available = device.status === 'available';
            const card = (
              <div className={`h-full border p-5 transition-colors ${available ? 'border-slate-200 bg-white hover:border-blue-300 hover:bg-blue-50' : 'border-slate-200 bg-slate-50 opacity-70'}`}>
                <Boxes className="mb-3 h-6 w-6 text-slate-400" />
                <h2 className="font-semibold text-slate-950">{device.name}</h2>
                <p className="mt-1 text-sm text-slate-500">{device.description}</p>
                <div className="mt-4">
                  {available ? (
                    <span className="inline-flex items-center gap-1 text-sm font-semibold text-blue-700">Start <ArrowRight className="h-4 w-4" /></span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-sm font-medium text-slate-500"><Clock className="h-4 w-4" /> Coming soon</span>
                  )}
                </div>
              </div>
            );
            return available ? (
              <Link key={device.id} href={device.href} className="block">{card}</Link>
            ) : (
              <div key={device.id} aria-disabled="true">{card}</div>
            );
          })}
        </div>
      </div>
    </DashboardLayout>
  );
}
