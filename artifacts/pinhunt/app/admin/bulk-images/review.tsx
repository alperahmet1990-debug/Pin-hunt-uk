/**
 * Old address of the Bulk Image Matcher's "Review eBay additions" screen. It
 * is now part of Live photos (#1056): this opens Live photos on "eBay, to
 * check", so existing links and notifications still land in the right place.
 */
import React from 'react';
import { Redirect, type Href } from 'expo-router';
import { OLD_ROUTE_TARGET } from '@/utils/bulkMatcherHome';

export default function ReviewRedirect() {
  return <Redirect href={OLD_ROUTE_TARGET.review as Href} />;
}
