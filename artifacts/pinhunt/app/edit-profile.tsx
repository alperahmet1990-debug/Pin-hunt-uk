/**
 * Edit Profile screen — pushed from the Profile tab.
 * Pre-filled with the current profile data. Validates username uniqueness.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  Share,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Feather } from '@expo/vector-icons';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useColors } from '@/hooks/useColors';
import { profileSaveErrorLine } from '@/utils/userError';
import { useProfile } from '@/context/ProfileContext';
import { useAuth } from '@/context/AuthContext';
import { supabase } from '@/lib/supabase';
import { readLocalFileBytes } from '@/utils/localFileBytes';
import { Avatar } from '@/components/Avatar';
import { radius, spacing } from '@/constants/theme';
import { FEATURES } from '@/constants/features';
import type { ListSharing, ProfileVisibility } from '@workspace/pin-repository';
import { sharedListUrl } from '@/utils/sharedListLink';

// ─── Geocoding API ────────────────────────────────────────────────────────────

import { API_BASE } from '@/lib/apiBase';

/**
 * Calls the server-side geocode endpoint.
 * Sends the user's JWT so the server can verify identity and write
 * approx_lat / approx_lng using the service-role key (bypassing column RLS).
 * Returns null on success, or an error message string on failure.
 */
async function geocodePostcode(postcode: string, jwt: string): Promise<string | null> {
  try {
    const res = await fetch(`${API_BASE}/geocode`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${jwt}`,
      },
      body: JSON.stringify({ postcode }),
    });
    if (res.ok) return null;
    const body = await res.json().catch(() => ({})) as { error?: string };
    return body.error ?? 'Geocoding failed. Please try again.';
  } catch {
    return 'Could not reach the server. Please check your connection and try again.';
  }
}

/**
 * Calls the server-side clear-location endpoint. Nulls approx_lat/approx_lng
 * server-side; the DB trigger flips hasLocationSet back to false.
 * Returns null on success, or an error message string on failure.
 */
async function clearLocation(jwt: string): Promise<string | null> {
  try {
    const res = await fetch(`${API_BASE}/geocode/clear`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${jwt}` },
    });
    if (res.ok) return null;
    const body = await res.json().catch(() => ({})) as { error?: string };
    return body.error ?? 'Failed to remove location. Please try again.';
  } catch {
    return 'Could not reach the server. Please check your connection and try again.';
  }
}

// ─── Validation ───────────────────────────────────────────────────────────────

const USERNAME_REGEX = /^[a-zA-Z0-9_.]{3,20}$/;

function validateUsername(value: string): string | null {
  const t = value.trim();
  if (!t) return 'Username is required';
  if (t.length < 3) return 'At least 3 characters';
  if (t.length > 20) return 'Maximum 20 characters';
  if (!USERNAME_REGEX.test(t)) return 'Letters, numbers, underscores and periods only';
  return null;
}

// ─── Screen ───────────────────────────────────────────────────────────────────

/**
 * Value to send for an optional text field. An emptied field that used to have a
 * value sends '' (the repository skips `undefined`, which left the old value
 * public); a field that was and stays empty is left out.
 */
function textUpdate(value: string, original: string | null | undefined): string | undefined {
  const trimmed = value.trim();
  if (trimmed) return trimmed;
  return original ? '' : undefined;
}

export default function EditProfileScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const { profile, updateMyProfile, checkUsernameAvailable, refreshProfile, getListSharing, setListSharing } = useProfile();
  const { session } = useAuth();
  const { section } = useLocalSearchParams<{ section?: string }>();

  // Scroll-to-section support (e.g. Profile tab location banner → "location")
  const scrollRef = useRef<ScrollView>(null);
  const locationSectionY = useRef<number | null>(null);
  // Messages → "Turn on messages" opens Trading Preferences (#1164).
  const tradingSectionY = useRef<number | null>(null);
  const didAutoScroll = useRef(false);

  const maybeScrollToSection = useCallback(() => {
    const y = section === 'location' ? locationSectionY.current
      : section === 'messages' ? tradingSectionY.current
      : null;
    if (y != null && !didAutoScroll.current) {
      didAutoScroll.current = true;
      // Small delay so layout settles before scrolling
      setTimeout(() => {
        scrollRef.current?.scrollTo({ y: Math.max(y - 12, 0), animated: true });
      }, 250);
    }
  }, [section]);

  // Pre-fill from current profile
  const userId = session?.user?.id;
  const [avatarUrl, setAvatarUrl] = useState<string | null>(profile?.avatarUrl ?? null);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);

  const uploadAndSetAvatar = async (uri: string) => {
    if (!userId) return;
    setUploadingAvatar(true);
    try {
      // Derive extension and MIME type from the URI.
      const rawExt = uri.split('?')[0].split('.').pop()?.toLowerCase() ?? 'jpg';
      const ext = ['jpg', 'jpeg', 'png', 'webp'].includes(rawExt) ? rawExt : 'jpg';
      const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
      // Always overwrite the same path so old photos don't accumulate in storage.
      const path = `${userId}/avatar.${ext}`;

      // Native: upload the file's bytes. React Native's { uri, name, type }
      // FormData part is rejected by expo/fetch since Expo SDK 57 (issue #1187).
      // Web keeps the FormData it has always sent.
      let body: Uint8Array | FormData;
      let options: { upsert: boolean; contentType?: string };
      if (Platform.OS === 'web') {
        body = new FormData();
        body.append('file', { uri, name: `avatar.${ext}`, type: mime } as unknown as Blob);
        options = { upsert: true };
      } else {
        body = await readLocalFileBytes(uri);
        options = { upsert: true, contentType: mime };
      }

      const { error } = await supabase.storage
        .from('avatars')
        .upload(path, body, options);
      if (error) throw new Error(error.message);

      // getPublicUrl is synchronous and never fails — bust cache with a timestamp
      // so the image reloads on every update without a CDN stale-hit.
      const { data } = supabase.storage.from('avatars').getPublicUrl(path);
      const url = `${data.publicUrl}?t=${Date.now()}`;
      setAvatarUrl(url);
      await updateMyProfile({ avatarUrl: url });
      await refreshProfile();
    } catch (e) {
      Alert.alert('Upload failed', profileSaveErrorLine(e));
    } finally {
      setUploadingAvatar(false);
    }
  };

  const handlePickAvatar = () => {
    const options: Array<{ text: string; style?: 'cancel' | 'destructive'; onPress?: () => void }> = [
      {
        text: 'Take Photo',
        onPress: async () => {
          const { status } = await ImagePicker.requestCameraPermissionsAsync();
          if (status !== 'granted') {
            Alert.alert('Permission required', 'Camera access is needed to take a photo.');
            return;
          }
          const result = await ImagePicker.launchCameraAsync({
            allowsEditing: true, aspect: [1, 1], quality: 0.85,
          });
          if (!result.canceled) await uploadAndSetAvatar(result.assets[0].uri);
        },
      },
      {
        text: 'Choose from Library',
        onPress: async () => {
          const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
          if (status !== 'granted') {
            Alert.alert('Permission required', 'Photo library access is needed.');
            return;
          }
          const result = await ImagePicker.launchImageLibraryAsync({
            allowsEditing: true, aspect: [1, 1], quality: 0.85,
          });
          if (!result.canceled) await uploadAndSetAvatar(result.assets[0].uri);
        },
      },
    ];
    if (avatarUrl) {
      options.push({
        text: 'Remove Photo',
        style: 'destructive',
        onPress: async () => {
          setAvatarUrl(null);
          await updateMyProfile({ avatarUrl: null });
          await refreshProfile();
        },
      });
    }
    options.push({ text: 'Cancel', style: 'cancel' });
    Alert.alert('Profile Photo', undefined, options);
  };

  const [username, setUsername] = useState(profile?.username ?? '');
  const [bio, setBio] = useState(profile?.bio ?? '');
  const [tradingRegion, setTradingRegion] = useState(profile?.tradingRegion ?? '');
  const [intlTrading, setIntlTrading] = useState(profile?.internationalTradingEnabled ?? false);
  const [allowTradeReqs, setAllowTradeReqs] = useState(profile?.allowTradeRequests ?? true);
  const [allowMsgs, setAllowMsgs] = useState(profile?.allowMessages ?? true);
  const [visibility, setVisibility] = useState<ProfileVisibility>(profile?.profileVisibility ?? 'public');

  // Public list pages (#147): null until loaded, and stays null (section
  // hidden) when the setting isn't available yet.
  const [savedSharing, setSavedSharing] = useState<ListSharing | null>(null);
  const [listSharing, setListSharingState] = useState<ListSharing | null>(null);
  useEffect(() => {
    let live = true;
    (getListSharing?.() ?? Promise.resolve(null))
      .then(value => { if (live && value) { setSavedSharing(value); setListSharingState(value); } })
      .catch(() => {});
    return () => { live = false; };
  }, [getListSharing]);

  // Local discovery (migration 007)
  const [town, setTown] = useState(profile?.town ?? '');
  const [county, setCounty] = useState(profile?.county ?? '');
  const [country, setCountry] = useState(profile?.country ?? '');
  const [postcode, setPostcode] = useState(profile?.postcode ?? '');
  const [nearbyDiscovery, setNearbyDiscovery] = useState(profile?.nearbyDiscoveryEnabled ?? false);
  const [preferredRadius, setPreferredRadius] = useState<number>(profile?.preferredRadiusMiles ?? 25);
  const [openToLocal, setOpenToLocal] = useState(profile?.openToLocalTrades ?? false);
  const [openToPostal, setOpenToPostal] = useState(profile?.openToPostalTrades ?? false);
  const [happyToTravel, setHappyToTravel] = useState(profile?.happyToTravel ?? false);

  const [usernameError, setUsernameError] = useState<string | null>(null);
  const [usernameAvailable, setUsernameAvailable] = useState<boolean | null>(null);
  const [checkingUsername, setCheckingUsername] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [geocodingStatus, setGeocodingStatus] = useState<'idle' | 'loading' | 'success' | 'error'>('idle');
  const [geocodingError, setGeocodingError] = useState<string | null>(null);
  const [removingLocation, setRemovingLocation] = useState(false);

  const handleRemoveLocation = () => {
    Alert.alert(
      'Remove location?',
      "Your saved location will be deleted and you'll no longer appear in Collectors Nearby. You can set it again anytime by entering your postcode.",
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            const jwt = session?.access_token;
            if (!jwt) return;
            setRemovingLocation(true);
            setGeocodingStatus('idle');
            setGeocodingError(null);
            const err = await clearLocation(jwt);
            if (err) {
              setGeocodingStatus('error');
              setGeocodingError(err);
            } else {
              setPostcode('');
              // The server also disables Nearby discovery when the location is
              // cleared — mirror that locally so the toggle turns off (and a
              // later Save doesn't re-enable it).
              setNearbyDiscovery(false);
              await refreshProfile();
            }
            setRemovingLocation(false);
          },
        },
      ],
    );
  };

  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const originalUsername = profile?.username ?? '';

  const handleUsernameChange = useCallback((value: string) => {
    setUsername(value);
    setUsernameAvailable(null);
    setSaveError(null);

    const err = validateUsername(value);
    setUsernameError(err);

    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (err || !value.trim()) return;

    // Skip availability check if username hasn't changed
    if (value.trim().toLowerCase() === originalUsername.toLowerCase()) {
      setUsernameAvailable(true);
      return;
    }

    debounceRef.current = setTimeout(async () => {
      setCheckingUsername(true);
      try {
        const available = await checkUsernameAvailable(value.trim());
        setUsernameAvailable(available);
        if (!available) setUsernameError('This username is taken');
      } catch {
        setUsernameAvailable(null);
      } finally {
        setCheckingUsername(false);
      }
    }, 500);
  }, [checkUsernameAvailable, originalUsername]);

  useEffect(() => {
    // Mark original username as available on mount
    if (originalUsername) setUsernameAvailable(true);
    return () => { if (debounceRef.current) clearTimeout(debounceRef.current); };
  }, [originalUsername]);

  const handleSave = async () => {
    const err = validateUsername(username);
    if (err) { setUsernameError(err); return; }
    if (usernameAvailable === false) return;

    setSaving(true);
    setSaveError(null);
    setGeocodingStatus('idle');
    setGeocodingError(null);

    try {
      await updateMyProfile({
        username: username.trim().toLowerCase(),
        bio: textUpdate(bio, profile?.bio),
        // null clears a stored avatar; undefined would be skipped by the repository.
        avatarUrl: avatarUrl ?? (profile?.avatarUrl ? null : undefined),
        tradingRegion: textUpdate(tradingRegion, profile?.tradingRegion),
        // Hidden settings are left out so saving never changes them (LP-7, #525).
        ...(FEATURES.internationalTrading ? { internationalTradingEnabled: intlTrading } : {}),
        allowTradeRequests: allowTradeReqs,
        allowMessages: allowMsgs,
        profileVisibility: visibility,
        // Local discovery
        town: textUpdate(town, profile?.town),
        county: textUpdate(county, profile?.county),
        country: textUpdate(country, profile?.country),
        ...(FEATURES.collectorsNearby
          ? { nearbyDiscoveryEnabled: nearbyDiscovery, preferredRadiusMiles: preferredRadius }
          : {}),
        ...(FEATURES.inPersonTrading ? { openToLocalTrades: openToLocal, happyToTravel: happyToTravel } : {}),
        openToPostalTrades: openToPostal,
      });
      if (listSharing && savedSharing && setListSharing
        && (listSharing.iso !== savedSharing.iso || listSharing.trade !== savedSharing.trade)) {
        await setListSharing({
          ...(listSharing.iso !== savedSharing.iso ? { iso: listSharing.iso } : {}),
          ...(listSharing.trade !== savedSharing.trade ? { trade: listSharing.trade } : {}),
        });
        setSavedSharing(listSharing);
      }
    } catch (err: unknown) {
      setSaveError(profileSaveErrorLine(err));
      setSaving(false);
      return;
    }

    // If the user provided a postcode, geocode it so approx_lat/lng are set
    // and hasLocationSet becomes true (via DB trigger from migration 008).
    const trimmedPostcode = FEATURES.collectorsNearby ? postcode.trim() : '';
    if (trimmedPostcode) {
      const jwt = session?.access_token;
      if (jwt) {
        setGeocodingStatus('loading');
        const geoError = await geocodePostcode(trimmedPostcode, jwt);
        if (geoError) {
          setGeocodingStatus('error');
          setGeocodingError(geoError);
          // Profile saved OK — let user see the error but stay on the screen
          setSaving(false);
          // Refresh profile so other fields are reflected
          await refreshProfile();
          return;
        }
        setGeocodingStatus('success');
        // Refresh profile so hasLocationSet is updated in context
        await refreshProfile();
      }
    }

    setSaving(false);
    router.back();
  };

  const canSave =
    !!username.trim() &&
    !usernameError &&
    usernameAvailable !== false &&
    !checkingUsername &&
    !saving &&
    geocodingStatus !== 'loading';

  return (
    <View style={[styles.root, { backgroundColor: colors.homeBackground }]}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : 'height'}>
        <ScrollView
          ref={scrollRef}
          contentContainerStyle={{ paddingTop: spacing.lg, paddingBottom: insets.bottom + spacing.xxxl + spacing.sm, paddingHorizontal: spacing.xl }}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* Avatar picker */}
          <View style={styles.avatarSection}>
            <TouchableOpacity onPress={handlePickAvatar} activeOpacity={0.8} style={styles.avatarWrap} accessibilityRole="button" accessibilityLabel="Change profile photo">
              <Avatar uri={avatarUrl} name={username || 'Me'} size={90} />
              <View style={[styles.avatarEditBadge, { backgroundColor: colors.homeCoral, borderColor: colors.homeBackground }]}>
                {uploadingAvatar
                  ? <ActivityIndicator size="small" color={colors.homeSurface} />
                  : <Feather name="camera" size={14} color={colors.homeSurface} />
                }
              </View>
            </TouchableOpacity>
            <Text style={[styles.avatarHint, { color: colors.homeMuted }]}>
              Tap to change photo
            </Text>
          </View>

          {/* Basic Info */}
          <SectionHeader title="Basic Info" />

          <Field label="Username *" error={usernameError}>
            <View style={[styles.inputRow, { borderColor: usernameError ? colors.destructive : colors.homeLine, backgroundColor: colors.homeSurface }]}>
              <Text style={[styles.atSign, { color: colors.homeMuted }]}>@</Text>
              <TextInput
                style={[styles.input, styles.inputFlex, { color: colors.homeInk }]}
                value={username}
                onChangeText={handleUsernameChange}
                placeholder="yourname"
                placeholderTextColor={colors.homeMuted}
                autoCapitalize="none"
                autoCorrect={false}
                maxLength={20}
              />
              {checkingUsername && <ActivityIndicator size="small" color={colors.homeMuted} />}
              {!checkingUsername && usernameAvailable === true && (
                <Feather name="check-circle" size={16} color={colors.owned} />
              )}
              {!checkingUsername && usernameAvailable === false && (
                <Feather name="x-circle" size={16} color={colors.destructive} />
              )}
            </View>
          </Field>

          <Field label="Bio">
            <TextInput
              style={[styles.input, styles.inputBlock, styles.inputMultiline, { color: colors.homeInk, borderColor: colors.homeLine, backgroundColor: colors.homeSurface }]}
              value={bio}
              onChangeText={setBio}
              placeholder="Tell other collectors about yourself…"
              placeholderTextColor={colors.homeMuted}
              multiline
              numberOfLines={3}
              maxLength={200}
            />
          </Field>

          <Field label="Trading Region">
            <TextInput
              style={[styles.input, styles.inputBlock, { color: colors.homeInk, borderColor: colors.homeLine, backgroundColor: colors.homeSurface }]}
              value={tradingRegion}
              onChangeText={setTradingRegion}
              placeholder="e.g. London, UK"
              placeholderTextColor={colors.homeMuted}
              maxLength={60}
            />
          </Field>

          {/* Trading Preferences */}
          <View
            onLayout={(e) => {
              tradingSectionY.current = e.nativeEvent.layout.y;
              maybeScrollToSection();
            }}
          >
            <SectionHeader title="Trading Preferences" />
          </View>

          <View style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
            {FEATURES.internationalTrading && (
              <>
                <ToggleRow
                  label="International Trading"
                  description="Allow trades outside the UK"
                  value={intlTrading}
                  onValueChange={setIntlTrading}
                />
                <View style={[styles.divider, { backgroundColor: colors.homeLine }]} />
              </>
            )}
            <ToggleRow
              label="Allow Trade Requests"
              description="Let collectors send you new trade proposals"
              value={allowTradeReqs}
              onValueChange={setAllowTradeReqs}
            />
            <View style={[styles.divider, { backgroundColor: colors.homeLine }]} />
            <ToggleRow
              label="Allow Messages"
              description="Let collectors start new chats with you. Off for new accounts. Existing chats and trades carry on."
              value={allowMsgs}
              onValueChange={setAllowMsgs}
            />
          </View>

          {/* Local trading and discovery */}
          <View
            onLayout={(e) => {
              locationSectionY.current = e.nativeEvent.layout.y;
              maybeScrollToSection();
            }}
          >
            <SectionHeader
              title={FEATURES.collectorsNearby || FEATURES.inPersonTrading ? 'Local Trading & Discovery' : 'Location'}
            />
          </View>

          {/* Postcode geocoding */}
          {FEATURES.collectorsNearby && (
            <Field
              label={profile?.hasLocationSet ? 'Update UK Postcode' : 'UK Postcode'}
              hint={
                profile?.hasLocationSet
                  ? 'Your location is set. Enter a new postcode to update it.'
                  : 'Enter your postcode so collectors nearby can discover you.'
              }
            >
              <View style={[styles.inputRow, { borderColor: geocodingStatus === 'error' ? colors.destructive : colors.homeLine, backgroundColor: colors.homeSurface }]}>
                <TextInput
                  style={[styles.input, styles.inputFlex, { color: colors.homeInk }]}
                  value={postcode}
                  onChangeText={(v) => {
                    setPostcode(v);
                    if (geocodingStatus !== 'idle') {
                      setGeocodingStatus('idle');
                      setGeocodingError(null);
                    }
                  }}
                  placeholder={
                    profile?.hasLocationSet && !profile?.postcode
                      ? 'Location already set — enter postcode to update'
                      : 'e.g. WD17 1AB'
                  }
                  placeholderTextColor={colors.homeMuted}
                  autoCapitalize="characters"
                  autoCorrect={false}
                  maxLength={8}
                />
                {geocodingStatus === 'loading' && <ActivityIndicator size="small" color={colors.homeMuted} />}
                {geocodingStatus === 'success' && <Feather name="check-circle" size={16} color={colors.owned} />}
                {geocodingStatus === 'error' && <Feather name="x-circle" size={16} color={colors.destructive} />}
                {geocodingStatus === 'idle' && profile?.hasLocationSet && !postcode && (
                  <Feather name="map-pin" size={16} color={colors.owned} />
                )}
              </View>
              {geocodingError && (
                <Text style={[styles.fieldError, { color: colors.destructive }]}>{geocodingError}</Text>
              )}
              {profile?.hasLocationSet && (
                <TouchableOpacity
                  onPress={handleRemoveLocation}
                  disabled={removingLocation}
                  style={[styles.removeLocationBtn, { borderColor: colors.destructive + '55' }]}
                  activeOpacity={0.7}
                >
                  {removingLocation ? (
                    <ActivityIndicator size="small" color={colors.destructive} />
                  ) : (
                    <>
                      <Feather name="x-circle" size={14} color={colors.destructive} />
                      <Text style={[styles.removeLocationText, { color: colors.destructive }]}>
                        Remove location
                      </Text>
                    </>
                  )}
                </TouchableOpacity>
              )}
            </Field>
          )}

          <Field label="Town / City">
            <TextInput
              style={[styles.input, styles.inputBlock, { color: colors.homeInk, borderColor: colors.homeLine, backgroundColor: colors.homeSurface }]}
              value={town}
              onChangeText={setTown}
              placeholder="e.g. Watford"
              placeholderTextColor={colors.homeMuted}
              maxLength={60}
            />
          </Field>

          <Field label="County / Region">
            <TextInput
              style={[styles.input, styles.inputBlock, { color: colors.homeInk, borderColor: colors.homeLine, backgroundColor: colors.homeSurface }]}
              value={county}
              onChangeText={setCounty}
              placeholder="e.g. Hertfordshire"
              placeholderTextColor={colors.homeMuted}
              maxLength={60}
            />
          </Field>

          <Field label="Country">
            <TextInput
              style={[styles.input, styles.inputBlock, { color: colors.homeInk, borderColor: colors.homeLine, backgroundColor: colors.homeSurface }]}
              value={country}
              onChangeText={setCountry}
              placeholder="e.g. England"
              placeholderTextColor={colors.homeMuted}
              maxLength={60}
            />
          </Field>

          <View style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
            {FEATURES.collectorsNearby && (
              <>
                <ToggleRow
                  label="Appear in Collectors Nearby"
                  description="Let nearby collectors discover your profile"
                  value={nearbyDiscovery}
                  onValueChange={setNearbyDiscovery}
                />
                <View style={[styles.divider, { backgroundColor: colors.homeLine }]} />
              </>
            )}
            {FEATURES.inPersonTrading && (
              <>
                <ToggleRow
                  label="Open to Local Trades"
                  description="Happy to meet up and trade in person"
                  value={openToLocal}
                  onValueChange={setOpenToLocal}
                />
                <View style={[styles.divider, { backgroundColor: colors.homeLine }]} />
              </>
            )}
            <ToggleRow
              label="Open to Postal Trades"
              description="Happy to trade by post"
              value={openToPostal}
              onValueChange={setOpenToPostal}
            />
            {FEATURES.inPersonTrading && (
              <>
                <View style={[styles.divider, { backgroundColor: colors.homeLine }]} />
                <ToggleRow
                  label="Happy to Travel"
                  description="Willing to travel to meet collectors"
                  value={happyToTravel}
                  onValueChange={setHappyToTravel}
                />
              </>
            )}
          </View>

          {FEATURES.collectorsNearby && nearbyDiscovery && (
            <View style={{ marginTop: spacing.md, gap: spacing.sm }}>
              <Text style={[styles.label, { color: colors.homeInk }]}>Discovery Radius</Text>
              <View style={styles.radiusRow}>
                {([10, 25, 50, 100] as const).map(r => (
                  <TouchableOpacity
                    key={r}
                    onPress={() => setPreferredRadius(r)}
                    style={[
                      styles.radiusPill,
                      {
                        backgroundColor: preferredRadius === r ? colors.homeCoral : colors.homeSurface,
                        borderColor: preferredRadius === r ? colors.homeCoral : colors.homeLine,
                      },
                    ]}
                    activeOpacity={0.75}
                  >
                    <Text style={[styles.radiusPillText, { color: preferredRadius === r ? colors.homeSurface : colors.homeInk }]}>
                      {r} mi
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>
            </View>
          )}

          <View style={[styles.privacyNote, { backgroundColor: colors.homeAqua }]}>
            <Feather name="shield" size={14} color={colors.homeMuted} />
            <Text style={[styles.privacyNoteText, { color: colors.homeMuted }]}>
              {FEATURES.collectorsNearby
                ? 'Your exact location is never shared. Only your town and county are shown to other collectors — approximate distance is shown as a band (e.g. "Within 10 miles"), not a precise figure.'
                : 'Only your town and county are shown to other collectors.'}
            </Text>
          </View>

          {/* Privacy */}
          <SectionHeader title="Privacy" />

          <View style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
            <VisibilityRow
              value={visibility}
              onChange={setVisibility}
            />
          </View>

          {/* Public list pages (#147) */}
          {listSharing && (
            <>
              <SectionHeader title="Shared lists" />
              <View style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}>
                <Text style={[styles.toggleDesc, styles.sharedIntro, { color: colors.homeMuted }]}>
                  Turn on a web page anyone with the link can open, even without PinHunt. It shows your username and the pins on that list. Nothing else.
                  {visibility === 'private' ? ' Your profile is private, so these pages stay hidden until you make it public.' : ''}
                </Text>
                {(['iso', 'trade'] as const).map((kind, i) => (
                  <View key={kind} style={i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.homeLine } : undefined}>
                    <ToggleRow
                      label={kind === 'iso' ? 'Share my ISO list' : 'Share my For Trade list'}
                      description={kind === 'iso' ? 'Pins you are looking for' : 'Pins you would trade'}
                      value={listSharing[kind]}
                      onValueChange={v => setListSharingState(prev => (prev ? { ...prev, [kind]: v } : prev))}
                    />
                    {listSharing[kind] && (profile?.username ?? '') !== '' && (
                      <SharedLinkRow
                        url={sharedListUrl(profile!.username!, kind)}
                        pending={savedSharing?.[kind] !== true}
                      />
                    )}
                  </View>
                ))}
              </View>
            </>
          )}

          {/* Save error */}
          {saveError && (
            <View style={[styles.errorBox, { backgroundColor: colors.destructive + '18', borderColor: colors.destructive + '40' }]}>
              <Text style={[styles.errorText, { color: colors.destructive }]}>{saveError}</Text>
            </View>
          )}

          <TouchableOpacity
            style={[styles.saveBtn, { backgroundColor: canSave ? colors.homeCoral : colors.homeAqua, shadowColor: colors.homeShadow }]}
            onPress={handleSave}
            disabled={!canSave}
            activeOpacity={0.8}
          >
            {saving ? (
              <ActivityIndicator color={colors.homeSurface} />
            ) : (
              <Text style={[styles.saveBtnText, { color: colors.homeSurface }]}>Save Changes</Text>
            )}
          </TouchableOpacity>
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
}

// ─── Sub-components ───────────────────────────────────────────────────────────

function SectionHeader({ title }: { title: string }) {
  const colors = useColors();
  return (
    <Text style={[styles.sectionHeader, { color: colors.homeMuted }]}>{title.toUpperCase()}</Text>
  );
}

function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: React.ReactNode }) {
  const colors = useColors();
  return (
    <View style={styles.fieldWrapper}>
      <Text style={[styles.label, { color: colors.homeInk }]}>{label}</Text>
      {hint && <Text style={[styles.fieldHint, { color: colors.homeMuted }]}>{hint}</Text>}
      {children}
      {error && <Text style={[styles.fieldError, { color: colors.destructive }]}>{error}</Text>}
    </View>
  );
}

function ToggleRow({ label, description, value, onValueChange }: {
  label: string;
  description: string;
  value: boolean;
  onValueChange(v: boolean): void;
}) {
  const colors = useColors();
  return (
    <View style={styles.toggleRow}>
      <View style={{ flex: 1 }}>
        <Text style={[styles.toggleLabel, { color: colors.homeInk }]}>{label}</Text>
        <Text style={[styles.toggleDesc, { color: colors.homeMuted }]}>{description}</Text>
      </View>
      <Switch
        accessibilityLabel={label}
        value={value}
        onValueChange={onValueChange}
        trackColor={{ false: colors.homeAqua, true: colors.homeCoral }}
        thumbColor={colors.homeSurface}
      />
    </View>
  );
}

function SharedLinkRow({ url, pending }: { url: string; pending: boolean }) {
  const colors = useColors();
  return (
    <View style={styles.sharedLinkRow}>
      <Text selectable style={[styles.sharedLinkText, { color: colors.homeInk }]} numberOfLines={2}>{url}</Text>
      {pending ? (
        <Text style={[styles.toggleDesc, { color: colors.homeMuted }]}>Save changes to turn this page on.</Text>
      ) : (
        <TouchableOpacity
          onPress={() => { Share.share({ message: url, url }).catch(() => {}); }}
          accessibilityRole="button"
          accessibilityLabel="Share link"
          style={[styles.sharedLinkBtn, { borderColor: colors.homeLine }]}
          activeOpacity={0.7}
        >
          <Feather name="share" size={14} color={colors.homeInk} />
          <Text style={[styles.sharedLinkBtnText, { color: colors.homeInk }]}>Share link</Text>
        </TouchableOpacity>
      )}
    </View>
  );
}

function VisibilityRow({ value, onChange }: { value: ProfileVisibility; onChange(v: ProfileVisibility): void }) {
  const colors = useColors();
  const options: Array<{ key: ProfileVisibility; label: string; desc: string }> = [
    { key: 'public', label: 'Public', desc: 'Anyone can find your profile' },
    { key: 'private', label: 'Private', desc: 'Only you can see your profile' },
  ];
  return (
    <View style={{ gap: 0 }}>
      {options.map((opt, i) => (
        <TouchableOpacity
          key={opt.key}
          style={[styles.visibilityOption, i > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.homeLine }]}
          onPress={() => onChange(opt.key)}
          activeOpacity={0.7}
        >
          <View style={{ flex: 1 }}>
            <Text style={[styles.toggleLabel, { color: colors.homeInk }]}>{opt.label}</Text>
            <Text style={[styles.toggleDesc, { color: colors.homeMuted }]}>{opt.desc}</Text>
          </View>
          <View style={[styles.radio, { borderColor: colors.homeCoral }]}>
            {value === opt.key && <View style={[styles.radioDot, { backgroundColor: colors.homeCoral }]} />}
          </View>
        </TouchableOpacity>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  sharedLinkRow: { gap: spacing.sm - 2, paddingHorizontal: spacing.md + 2, paddingBottom: spacing.md },
  sharedIntro: { paddingHorizontal: spacing.md + 2, paddingTop: spacing.md + 2 },
  sharedLinkText: { fontSize: 13, fontFamily: 'Inter_500Medium' },
  sharedLinkBtn: { flexDirection: 'row', alignItems: 'center', alignSelf: 'flex-start', gap: 6, paddingHorizontal: spacing.md, paddingVertical: spacing.sm - 2, borderWidth: 1, borderRadius: radius.sm },
  sharedLinkBtnText: { fontSize: 13, fontFamily: 'Inter_600SemiBold' },
  sectionHeader: { fontSize: 11, fontFamily: 'Inter_600SemiBold', letterSpacing: 0.8, marginTop: spacing.xxl, marginBottom: spacing.sm },
  fieldWrapper: { gap: spacing.sm - 2, marginBottom: spacing.lg },
  label: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  fieldError: { fontSize: 12, fontFamily: 'Inter_400Regular' },
  fieldHint: { fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 16, marginTop: -2 },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.md,
    gap: spacing.sm,
  },
  atSign: { fontSize: 16, fontFamily: 'Inter_500Medium' },
  input: { fontSize: 16, fontFamily: 'Inter_400Regular', borderRadius: radius.sm },
  inputFlex: { flex: 1 },
  inputBlock: { borderWidth: 1, paddingHorizontal: spacing.md, paddingVertical: spacing.md },
  inputMultiline: { minHeight: 80, textAlignVertical: 'top' },
  card: { borderWidth: 1, borderRadius: radius.md, overflow: 'hidden' },
  divider: { height: StyleSheet.hairlineWidth, marginHorizontal: spacing.md + 2 },
  toggleRow: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.md + 2, paddingVertical: spacing.md + 2, gap: spacing.md },
  toggleLabel: { fontSize: 15, fontFamily: 'Inter_500Medium' },
  toggleDesc: { fontSize: 12, fontFamily: 'Inter_400Regular', marginTop: 2 },
  visibilityOption: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.md + 2, paddingVertical: spacing.md + 2, gap: spacing.md },
  radio: { width: 20, height: 20, borderRadius: 10, borderWidth: 2, alignItems: 'center', justifyContent: 'center' },
  radioDot: { width: 10, height: 10, borderRadius: 5 },
  errorBox: { borderWidth: 1, borderRadius: radius.sm, padding: spacing.md, marginBottom: spacing.md },
  errorText: { fontSize: 14, fontFamily: 'Inter_400Regular', lineHeight: 20 },
  saveBtn: {
    borderRadius: radius.md, paddingVertical: spacing.lg, alignItems: 'center', marginTop: spacing.xs,
    shadowOpacity: 0.2, shadowRadius: 10, shadowOffset: { width: 0, height: 5 }, elevation: 3,
  },
  saveBtnText: { fontSize: 16, fontFamily: 'Inter_600SemiBold' },
  radiusRow: { flexDirection: 'row', gap: spacing.sm },
  radiusPill: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: spacing.sm + 2,
    borderRadius: radius.sm,
    borderWidth: 1,
  },
  radiusPillText: { fontSize: 14, fontFamily: 'Inter_500Medium' },
  removeLocationBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs + 2,
    borderWidth: 1,
    borderRadius: radius.sm,
    paddingVertical: spacing.sm + 2,
    marginTop: spacing.sm,
  },
  removeLocationText: { fontSize: 14, fontFamily: 'Inter_500Medium' },
  privacyNote: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.sm,
    padding: spacing.md,
    marginTop: spacing.md,
    marginBottom: spacing.xs,
    borderRadius: radius.sm,
  },
  privacyNoteText: { flex: 1, fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 18 },

  // Avatar picker
  avatarSection: { alignItems: 'center', paddingVertical: spacing.xl },
  avatarWrap: { position: 'relative' },
  avatarEditBadge: {
    position: 'absolute', bottom: 0, right: 0,
    width: 28, height: 28, borderRadius: 14,
    alignItems: 'center', justifyContent: 'center',
    borderWidth: 2,
  },
  avatarHint: { fontSize: 12, fontFamily: 'Inter_400Regular', marginTop: spacing.sm },
});
