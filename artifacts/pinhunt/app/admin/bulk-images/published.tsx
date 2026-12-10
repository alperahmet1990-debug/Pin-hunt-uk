/**
 * Old address of the Bulk Image Matcher's "Published photos" screen. It is
 * now part of Live photos (#1056): this opens Live photos on Needs fixing, so
 * existing links and notifications still land in the right place.
 */
import React from 'react';
import { Redirect, type Href } from 'expo-router';
import { OLD_ROUTE_TARGET } from '@/utils/bulkMatcherHome';

export default function PublishedRedirect() {
  return <Redirect href={OLD_ROUTE_TARGET.published as Href} />;
}
