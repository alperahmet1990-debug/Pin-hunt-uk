/**
 * Sign Out guard (#684): shown when collection changes haven't reached the
 * server yet. In-app, not Alert, so both buttons work on Expo web (memory:
 * expo-web-action-confirmations).
 */
import React from 'react';
import { Modal, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { Feather } from '@expo/vector-icons';
import { useColors } from '@/hooks/useColors';

interface Props {
  visible: boolean;
  count: number;
  onKeep: () => void;
  onSignOut: () => void;
}

export function SignOutUnsyncedSheet({ visible, count, onKeep, onSignOut }: Props) {
  const colors = useColors();
  const noun = count === 1 ? 'change hasn’t' : 'changes haven’t';
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onKeep} statusBarTranslucent>
      <View style={styles.backdrop}>
        <View
          accessibilityViewIsModal
          testID="signout-unsynced"
          style={[styles.card, { backgroundColor: colors.homeSurface, borderColor: colors.homeLine }]}
        >
          <View style={[styles.icon, { backgroundColor: colors.homeAqua }]}>
            <Feather name="alert-circle" size={24} color={colors.homeCoralDeep} />
          </View>
          <Text accessibilityRole="header" style={[styles.title, { color: colors.homeInk }]}>
            Not everything has synced
          </Text>
          <Text style={[styles.body, { color: colors.homeInk }]}>
            {`${count} ${noun} synced yet. If you sign out now they'll be lost.`}
          </Text>
          <TouchableOpacity
            onPress={onKeep}
            activeOpacity={0.85}
            accessibilityRole="button"
            style={[styles.primary, { backgroundColor: colors.homeCoral }]}
          >
            <Text style={[styles.primaryLabel, { color: colors.homeSurface }]}>Keep me signed in</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={onSignOut} accessibilityRole="button" style={styles.secondary}>
            <Text style={[styles.secondaryLabel, { color: colors.homeCoralDeep }]}>Sign out anyway</Text>
          </TouchableOpacity>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 16, backgroundColor: 'rgba(0,0,0,0.45)' },
  card: { width: '100%', maxWidth: 380, borderRadius: 24, borderWidth: 1, padding: 22, alignItems: 'center' },
  icon: { width: 52, height: 52, borderRadius: 18, alignItems: 'center', justifyContent: 'center', marginBottom: 12 },
  title: { fontSize: 20, fontFamily: 'Inter_700Bold', textAlign: 'center', marginBottom: 10 },
  body: { fontSize: 14, lineHeight: 20, fontFamily: 'Inter_400Regular', textAlign: 'center', marginBottom: 10, alignSelf: 'stretch' },
  primary: { alignSelf: 'stretch', minHeight: 48, borderRadius: 14, alignItems: 'center', justifyContent: 'center', marginTop: 8, paddingHorizontal: 12 },
  primaryLabel: { fontSize: 15, fontFamily: 'Inter_600SemiBold' },
  secondary: { alignSelf: 'stretch', minHeight: 44, alignItems: 'center', justifyContent: 'center', marginTop: 6 },
  secondaryLabel: { fontSize: 14, fontFamily: 'Inter_600SemiBold' },
});
