export type DeviceType = {
  id: string;
  name: string;
  description: string;
  href: string;
  status: 'available' | 'coming-soon';
};

/**
 * Every fabricable device type, shown as a chooser on the "Create a Device"
 * entry point. BackSlab is the first device; add new entries here as more
 * device types come online instead of hard-coding new pages/routes.
 */
export const DEVICE_TYPES: DeviceType[] = [
  {
    id: 'backslab',
    name: 'BackSlab',
    description: 'Pediatric back slab cast fabrication from seven measurements.',
    href: '/dashboard/professional/backslabs',
    status: 'available',
  },
];
