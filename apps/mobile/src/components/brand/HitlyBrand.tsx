import { Image, Text } from 'react-native'
import { colors } from '../../theme'

export function HitlyWordmark({
  size = 18,
  color = colors.text,
}: {
  size?: number
  color?: string
}) {
  return (
    <Text accessibilityLabel="HITLy" style={{ fontSize: size, fontWeight: '700', color, letterSpacing: -0.3 }}>
      HITL
      <Text
        style={{
          fontSize: size * 0.62,
          fontStyle: 'italic',
          fontWeight: '700',
          lineHeight: size * 0.7,
          transform: [{ translateY: size * 0.12 }],
        }}
      >
        y
      </Text>
    </Text>
  )
}

/** The current brand mark: H-and-check app icon as a rounded tile. */
export function HitlyBrandTile({ size = 48 }: { size?: number }) {
  return (
    <Image
      source={require('../../../assets/icons/app-icon.png')}
      style={{ width: size, height: size, borderRadius: size * 0.18 }}
      resizeMode="cover"
      accessibilityLabel="HITLy"
    />
  )
}
