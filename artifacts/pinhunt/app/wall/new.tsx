/**
 * New wall photo (migration 123): pick a photo of a pinboard, add an
 * optional caption, post it to your profile wall. No recognition or pin
 * matching — it's just a picture, Instagram-style.
 */
import React, { useState } from 'react';
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Stack, useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import * as ImagePicker from 'expo-image-picker';
import { Image } from 'expo-image';
import { useColors } from '@/hooks/useColors';
import { useMarketplace } from '@/hooks/useMarketplace';
import { ScreenHeader } from '@/components/ui/ScreenHeader';
import { Button } from '@/components/ui/Button';
import { useToast } from '@/components/ui/Toast';
import { radius, spacing } from '@/constants/theme';
import { PhotoPrepareError, removeWallPhotoFile, uploadWallPhoto } from '@/utils/communityPhoto';
import { wallPostErrorLine } from '@/utils/userError';

const WALL_CAPTION_MAX = 500;

export default function NewWallPhotoScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const router = useRouter();
  const toast = useToast();
  const { repo, userId } = useMarketplace();

  const [localUri, setLocalUri] = useState<string | null>(null);
  const [caption, setCaption] = useState('');
  const [posting, setPosting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const pickPhoto = async () => {
    setError(null);
    try {
      // Web must open the picker straight from the click (user activation);
      // native asks for library access first.
      if (Platform.OS !== 'web') {
        const { status } = await ImagePicker.requestMediaLibraryPermissionsAsync();
        if (status !== 'granted') {
          setError('Allow photo library access in Settings to add a photo.');
          return;
        }
      }
      const result = await ImagePicker.launchImageLibraryAsync({
        mediaTypes: ['images'],
        allowsMultipleSelection: false,
        quality: 0.9,
        exif: false,
      });
      if (!result.canceled && result.assets[0]) setLocalUri(result.assets[0].uri);
    } catch {
      setError("Couldn't open your photos. Please try again.");
    }
  };

  const post = async () => {
    if (!repo || !userId || !localUri || posting) return;
    setPosting(true);
    setError(null);
    let uploadedPath: string | null = null;
    try {
      uploadedPath = await uploadWallPhoto(userId, localUri);
      await repo.addWallPhoto(userId, { imagePath: uploadedPath, caption: caption.trim() || undefined });
      toast.show({ message: 'Posted to your wall' });
      router.back();
    } catch (e) {
      // The row wasn't saved (e.g. a posting limit): don't leave the file behind.
      if (uploadedPath) void removeWallPhotoFile(uploadedPath);
      // Say which step failed and why (the server's reason included).
      const step = e instanceof PhotoPrepareError ? 'read' : uploadedPath ? 'save' : 'upload';
      setError(wallPostErrorLine(step, e));
    } finally {
      setPosting(false);
    }
  };

  const canPost = !!repo && !!userId && !!localUri && !posting;

  return (
    <>
      <Stack.Screen options={{ headerShown: false }} />
      <KeyboardAvoidingView
        style={[styles.root, { backgroundColor: colors.homeBackground }]}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      >
        <ScreenHeader title="Add to your wall" />
        <ScrollView
          contentContainerStyle={[styles.scroll, { paddingBottom: insets.bottom + spacing.xxxl }]}
          keyboardShouldPersistTaps="handled"
        >
          <Pressable
            onPress={() => { void pickPhoto(); }}
            disabled={posting}
            accessibilityRole="button"
            accessibilityLabel={localUri ? 'Change photo' : 'Choose a photo'}
            testID="wall-pick-photo"
            style={[styles.preview, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
          >
            {localUri ? (
              <>
                <Image source={{ uri: localUri }} style={StyleSheet.absoluteFill} contentFit="cover" accessible={false} />
                <View style={[styles.changeBadge, { backgroundColor: colors.homeInk + 'B3' }]}>
                  <Feather name="image" size={13} color={colors.homeSurface} />
                  <Text style={[styles.changeText, { color: colors.homeSurface }]}>Change</Text>
                </View>
              </>
            ) : (
              <View style={styles.placeholder}>
                <Feather name="camera" size={32} color={colors.homeCoral} />
                <Text style={[styles.placeholderTitle, { color: colors.homeInk }]}>Choose a photo</Text>
                <Text style={[styles.placeholderText, { color: colors.homeMuted }]}>
                  Show off a pinboard, lanyard or display
                </Text>
              </View>
            )}
          </Pressable>

          <Text style={[styles.label, { color: colors.homeMuted }]}>CAPTION (OPTIONAL)</Text>
          <TextInput
            value={caption}
            onChangeText={t => setCaption(t.slice(0, WALL_CAPTION_MAX))}
            placeholder="Say something about this board…"
            placeholderTextColor={colors.homeMuted}
            multiline
            maxLength={WALL_CAPTION_MAX}
            editable={!posting}
            accessibilityLabel="Caption"
            testID="wall-caption"
            style={[styles.input, { color: colors.homeInk, backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
          />
          <Text style={[styles.count, { color: colors.homeMuted }]}>{caption.length}/{WALL_CAPTION_MAX}</Text>

          {error ? (
            <Text accessibilityRole="alert" testID="wall-post-error" style={[styles.error, { color: colors.destructive }]}>
              {error}
            </Text>
          ) : null}

          <Text style={[styles.note, { color: colors.homeMuted }]}>
            Anyone who can see your profile can see your wall. Keep personal details like addresses out of shot.
          </Text>

          <Button
            label={posting ? 'Posting…' : 'Post to wall'}
            icon="upload"
            onPress={() => { void post(); }}
            disabled={!canPost}
            loading={posting}
            testID="wall-post-button"
          />
        </ScrollView>
      </KeyboardAvoidingView>
    </>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  scroll: { padding: spacing.lg, gap: spacing.sm },
  preview: {
    width: '100%',
    aspectRatio: 1,
    maxWidth: 560,
    alignSelf: 'center',
    borderWidth: 1,
    borderRadius: radius.lg,
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  placeholder: { alignItems: 'center', gap: spacing.sm, padding: spacing.xl },
  placeholderTitle: { fontSize: 16, fontFamily: 'Inter_600SemiBold' },
  placeholderText: { fontSize: 13, fontFamily: 'Inter_400Regular', textAlign: 'center' },
  changeBadge: {
    position: 'absolute',
    right: spacing.sm,
    bottom: spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.sm,
    paddingVertical: spacing.xs,
    borderRadius: 999,
  },
  changeText: { fontSize: 12, fontFamily: 'Inter_600SemiBold' },
  label: { fontSize: 11, fontFamily: 'Inter_700Bold', letterSpacing: 0.8, marginTop: spacing.lg },
  input: {
    minHeight: 88,
    borderWidth: 1,
    borderRadius: radius.md,
    padding: spacing.md,
    fontSize: 15,
    fontFamily: 'Inter_400Regular',
    textAlignVertical: 'top',
  },
  count: { fontSize: 11, fontFamily: 'Inter_400Regular', alignSelf: 'flex-end' },
  error: { fontSize: 13, fontFamily: 'Inter_500Medium' },
  note: { fontSize: 12, fontFamily: 'Inter_400Regular', lineHeight: 17, marginVertical: spacing.sm },
});
