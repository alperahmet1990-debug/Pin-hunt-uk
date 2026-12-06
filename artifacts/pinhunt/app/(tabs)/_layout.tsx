import React from 'react';
import { ColorValue, Platform, StyleSheet, useWindowDimensions, View } from 'react-native';
import { useResolvedColorScheme } from '@/hooks/useAppearance';
import { useColors } from '@/hooks/useColors';
import { Feather, Ionicons } from '@expo/vector-icons';
import { BlurView } from 'expo-blur';
import { isLiquidGlassAvailable } from 'expo-glass-effect';
import { Tabs } from 'expo-router';
import { NativeTabs } from 'expo-router/unstable-native-tabs';
import { SymbolView } from 'expo-symbols';
import { useSubmissionNotifications } from '@/context/SubmissionNotificationsContext';
import { useUnreadMessages } from '@/context/UnreadMessagesContext';
import { Text } from 'react-native';
import { WEB_TAB_BAR_HEIGHT } from '@/utils/tabBarSpace';

// ─── Community tab icon with unread-message count badge ──────────────────────

function CommunityTabIcon({ color, count }: { color: ColorValue; count: number }) {
  const isIOS = Platform.OS === 'ios';
  return (
    <View>
      {isIOS ? (
        <SymbolView name="bubble.left.and.bubble.right" tintColor={color} size={24} />
      ) : (
        <Feather name="message-circle" size={22} color={color} />
      )}
      {count > 0 && (
        <View style={styles.countBadge}>
          <Text style={styles.countBadgeText}>{count > 9 ? '9+' : count}</Text>
        </View>
      )}
    </View>
  );
}

// ─── Native tab layout (iOS Liquid Glass / native look) ───────────────────────

function NativeTabLayout() {
  const { totalUnread } = useUnreadMessages();
  // The selected tab takes the colour theme's accent, like the classic tabs
  // below (#893). Unselected tabs keep the system colour, which Liquid Glass
  // adapts to whatever scrolls behind the bar. Re-renders on a theme or
  // light/dark change, so the bar follows at once.
  const colors = useColors();
  return (
    <NativeTabs tintColor={colors.homeCoral}>
      <NativeTabs.Trigger name="index">
        <NativeTabs.Trigger.Icon sf={{ default: 'house', selected: 'house.fill' }} />
        <NativeTabs.Trigger.Label>Home</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="community">
        <NativeTabs.Trigger.Icon sf={{ default: 'bubble.left.and.bubble.right', selected: 'bubble.left.and.bubble.right.fill' }} />
        <NativeTabs.Trigger.Label>Community</NativeTabs.Trigger.Label>
        {totalUnread > 0 && <NativeTabs.Trigger.Badge>{totalUnread > 9 ? '9+' : String(totalUnread)}</NativeTabs.Trigger.Badge>}
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="scan">
        <NativeTabs.Trigger.Icon sf={{ default: 'camera', selected: 'camera.fill' }} />
        <NativeTabs.Trigger.Label>Find</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="collection">
        <NativeTabs.Trigger.Icon sf={{ default: 'heart', selected: 'heart.fill' }} />
        <NativeTabs.Trigger.Label>Collection</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
      <NativeTabs.Trigger name="profile">
        <NativeTabs.Trigger.Icon sf={{ default: 'person', selected: 'person.fill' }} />
        <NativeTabs.Trigger.Label>Profile</NativeTabs.Trigger.Label>
      </NativeTabs.Trigger>
    </NativeTabs>
  );
}

// ─── Profile tab icon with optional badge dot ─────────────────────────────────

function ProfileTabIcon({ color, hasBadge }: { color: ColorValue; hasBadge: boolean }) {
  const isIOS = Platform.OS === 'ios';
  return (
    <View>
      {isIOS ? (
        <SymbolView name="person" tintColor={color} size={24} />
      ) : (
        <Feather name="user" size={22} color={color} />
      )}
      {hasBadge && (
        <View style={styles.badgeDot} />
      )}
    </View>
  );
}

// ─── Classic tab layout (Android + Web) ──────────────────────────────────────

function ClassicTabLayout() {
  const colors = useColors();
  const colorScheme = useResolvedColorScheme();
  const isDark = colorScheme === 'dark';
  const isIOS = Platform.OS === 'ios';
  const isWeb = Platform.OS === 'web';
  // At 320 pt five tabs get ~64 pt each: a slightly smaller label keeps
  // "Community" whole instead of "Commun…" (B-P2-04).
  const { width } = useWindowDimensions();
  const narrow = width < 360;
  const { unseenCount } = useSubmissionNotifications();
  const { totalUnread } = useUnreadMessages();

  return (
    <Tabs
      screenOptions={{
        tabBarActiveTintColor: colors.homeCoral,
        tabBarInactiveTintColor: colors.homeMuted,
        tabBarLabelStyle: narrow ? { fontSize: 10, letterSpacing: -0.2 } : undefined,
        tabBarItemStyle: narrow ? { paddingLeft: 0, paddingRight: 0 } : undefined,
        headerShown: false,
        tabBarStyle: {
          position: 'absolute',
          backgroundColor: isIOS ? 'transparent' : colors.homeSurface,
          borderTopWidth: isWeb ? 1 : 0,
          borderTopColor: colors.homeLine,
          elevation: 0,
          height: isWeb ? WEB_TAB_BAR_HEIGHT : undefined,
        },
        tabBarBackground: () =>
          isIOS ? (
            <BlurView
              intensity={100}
              tint={isDark ? 'dark' : 'light'}
              style={StyleSheet.absoluteFill}
            />
          ) : isWeb ? (
            <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.homeSurface }]} />
          ) : null,
      }}
    >
      {/* Home (index) */}
      <Tabs.Screen
        name="index"
        options={{
          title: 'Home',
          tabBarIcon: ({ color }) =>
            isIOS ? (
              <SymbolView name="house" tintColor={color} size={24} />
            ) : (
              <Feather name="home" size={22} color={color} />
            ),
        }}
      />

      {/* Community */}
      <Tabs.Screen
        name="community"
        options={{
          title: 'Community',
          tabBarIcon: ({ color }) => <CommunityTabIcon color={color} count={totalUnread} />,
        }}
      />

      {/* Scan */}
      <Tabs.Screen
        name="scan"
        options={{
          title: 'Find',
          tabBarIcon: ({ color }) => isIOS
            ? <SymbolView name="camera" tintColor={color} size={24} />
            : <Feather name="camera" size={22} color={color} />,
        }}
      />

      {/* Collection */}
      <Tabs.Screen
        name="collection"
        options={{
          title: 'Collection',
          tabBarIcon: ({ color }) =>
            isIOS ? (
              <SymbolView name="heart" tintColor={color} size={24} />
            ) : (
              <Ionicons name="heart-outline" size={22} color={color} />
            ),
        }}
      />

      {/* Profile */}
      <Tabs.Screen
        name="profile"
        options={{
          title: 'Profile',
          tabBarIcon: ({ color }) => (
            <ProfileTabIcon color={color} hasBadge={unseenCount > 0} />
          ),
        }}
      />

    </Tabs>
  );
}

// ─── Export ───────────────────────────────────────────────────────────────────

export default function TabLayout() {
  if (isLiquidGlassAvailable()) {
    return <NativeTabLayout />;
  }
  return <ClassicTabLayout />;
}

const styles = StyleSheet.create({
  countBadge: {
    position: 'absolute',
    top: -5,
    right: -9,
    minWidth: 16,
    height: 16,
    borderRadius: 8,
    paddingHorizontal: 4,
    backgroundColor: '#EF4444',
    alignItems: 'center',
    justifyContent: 'center',
  },
  countBadgeText: { color: '#fff', fontSize: 10, fontFamily: 'Inter_700Bold' },
  badgeDot: {
    position: 'absolute',
    top: -2,
    right: -4,
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#EF4444',
  },
});
