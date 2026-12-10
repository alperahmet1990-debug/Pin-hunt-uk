/**
 * Old address of the Bulk Image Matcher's "Published today" screen. It is now
 * part of Live photos (#1056): this opens Live photos on Today, so existing
 * links and notifications still land in the right place.
 */
import React from 'react';
import { Redirect, type Href } from 'expo-router';
import { OLD_ROUTE_TARGET } from '@/utils/bulkMatcherHome';

export default function PublishedTodayRedirect() {
  return <Redirect href={OLD_ROUTE_TARGET['published-today'] as Href} />;
}
