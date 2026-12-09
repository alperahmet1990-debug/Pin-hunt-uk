/**
 * The pin scanner in pick mode (#988): opened by "Scan a pin" in the
 * catalogue's search box. "That's it" hands the pin back (utils/scanPickHandoff)
 * and closes; Close goes back with nothing changed.
 */
import React from 'react';
import { ScanView } from './(tabs)/scan';

export default function ScanPickScreen() {
  return <ScanView pick />;
}
