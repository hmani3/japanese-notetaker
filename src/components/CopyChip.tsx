import React from 'react';
import { StyleSheet, Text, TouchableOpacity } from 'react-native';

interface CopyChipProps {
  copied: boolean;
  onPress: () => void;
  label?: string;
}

export const CopyChip: React.FC<CopyChipProps> = ({ copied, onPress, label = 'Copy' }) => {
  return (
    <TouchableOpacity
      style={[styles.btn, copied && styles.btnCopied]}
      onPress={(e) => {
        e.stopPropagation?.();
        onPress();
      }}
      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
      activeOpacity={0.7}
      accessibilityRole="button"
      accessibilityLabel={copied ? 'Copied to clipboard' : label}
    >
      <Text style={[styles.text, copied && styles.textCopied]}>
        {copied ? 'Copied' : label}
      </Text>
    </TouchableOpacity>
  );
};

const styles = StyleSheet.create({
  btn: {
    backgroundColor: '#22222C',
    borderWidth: 1,
    borderColor: '#323240',
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 4,
    marginLeft: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  btnCopied: {
    backgroundColor: '#192E22',
    borderColor: '#2ED573',
  },
  text: {
    color: '#B2B2C6',
    fontSize: 11,
    fontWeight: '600',
  },
  textCopied: {
    color: '#2ED573',
  },
});
