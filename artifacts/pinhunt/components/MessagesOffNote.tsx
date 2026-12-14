/**
 * #1164: shown when the collector's own "Allow messages" is off (the default
 * for new accounts from migration 127), with a link to the setting. Used on
 * Messages and when starting a chat, so a new collector meets it the first
 * time they message someone.
 */
import React from 'react';
import { StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { useRouter } from 'expo-router';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';
import { radius, spacing } from '@/constants/theme';

export function MessagesOffNote({ body }: { body: string }) {
  const colors = useColors();
  const router = useRouter();
  return (
    <TouchableOpacity
      testID="messages-off-note"
      onPress={() => router.push({ pathname: '/edit-profile', params: { section: 'messages' } })}
      accessibilityRole="button"
      accessibilityLabel={`Your messages are off. ${body} Turn on messages in Edit Profile.`}
      activeOpacity={0.82}
      style={[styles.note, { backgroundColor: colors.homeAqua, borderColor: colors.homeLine }]}
    >
      <Feather name="bell-off" size={16} color={colors.homeMuted} />
      <View style={styles.text}>
        <Text style={[styles.title, { color: colors.homeInk }]}>Your messages are off</Text>
        <Text style={[styles.body, { color: colors.homeMuted }]}>{body}</Text>
        <Text style={[styles.link, { color: colors.homeCoralDeep }]}>Turn on messages</Text>
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  note: { flexDirection: 'row', gap: spacing.sm, padding: spacing.md, borderWidth: 1, borderRadius: radius.lg },
  text: { flex: 1, gap: 2 },
  title: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
  body: { fontSize: 13, fontFamily: 'Inter_400Regular', lineHeight: 18 },
  link: { fontSize: 13, fontFamily: 'Inter_600SemiBold', marginTop: 4 },
});
