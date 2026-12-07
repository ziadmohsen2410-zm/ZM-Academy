// Flutter's latest stable channel currently flags the standard Material import as deprecated.
// Keep the standard Flutter Material API for Android compatibility while the SDK transition settles.
// ignore_for_file: deprecated_member_use

// Design tokens for the ZM AI Control Room.
//
// Direction E, approved 7 Dec 2026: deep-space base, blue primary, red-violet
// atmosphere only. Red never carries a status, so running / done / failed keep
// their own hues and the brand hue stays reserved for actions and structure.
//
// Every colour and type size the app uses is defined here and reaches the
// screens through ThemeData or these constants, so a future palette change is
// one file, not a sweep through every screen.

import 'package:flutter/material.dart';

abstract final class ZmColors {
  // Space base and the layered surfaces that sit on it.
  static const Color base = Color(0xFF04060D);
  static const Color surface = Color(0xFF0B1220);
  static const Color surfaceHi = Color(0xFF101A2B);
  static const Color hairline = Color(0xFF1E2A3D);

  // Brand. The blue carries actions, links and structure; the red-violet is
  // atmosphere only and never paints text, icons or a status.
  static const Color brand = Color(0xFF4C86F7);
  static const Color brandSoft = Color(0xFF8FB8FF);
  static const Color onBrand = Color(0xFF041029);
  static const Color atmosphere = Color(0xFF922C54);

  // Text tiers. Measured against base: 17.5, 6.9, 5.8, 5.2, 7.6.
  static const Color text = Color(0xFFE9EFF6);
  static const Color muted = Color(0xFF8A98AA);
  static const Color faint = Color(0xFF7C8A9C);
  static const Color hint = Color(0xFF748295);
  static const Color label = Color(0xFF93A0B2);

  // Status vocabulary, deliberately outside the brand hue.
  // Measured against base: 10.8 running, 8.9 done, 8.0 failed.
  static const Color run = Color(0xFFE9B45F);
  static const Color done = Color(0xFF4FC08D);
  static const Color doneSoft = Color(0xFF9FE0C0);
  static const Color fail = Color(0xFFFF7A6B);

  // Status tints and the two chat bubble fills.
  static const Color runTint = Color(0x1FE9B45F);
  static const Color doneTint = Color(0x1F4FC08D);
  static const Color failTint = Color(0x1FFF7A6B);
  static const Color bubbleAgent = Color(0x244C86F7);
  static const Color bubbleUser = Color(0xFF0F1725);
}

abstract final class ZmType {
  // Five sizes, three visual tiers: a heading, a title, and small supporting
  // text. Anything outside this scale is a mistake, not a choice.
  static const double display = 23;
  static const double title = 15;
  static const double body = 13.5;
  static const double meta = 11.5;
  static const double micro = 10;
}

/// The app theme. Screens must not define their own ThemeData or palette.
ThemeData zmTheme() {
  const scheme = ColorScheme.dark(
    primary: ZmColors.brand,
    onPrimary: ZmColors.onBrand,
    secondary: ZmColors.brandSoft,
    onSecondary: ZmColors.onBrand,
    surface: ZmColors.surface,
    onSurface: ZmColors.text,
    error: ZmColors.fail,
    onError: ZmColors.onBrand,
  );
  return ThemeData(
    brightness: Brightness.dark,
    useMaterial3: true,
    fontFamily: 'Roboto',
    colorScheme: scheme,
    // The space backdrop below paints the background, so the scaffold itself
    // stays transparent.
    scaffoldBackgroundColor: Colors.transparent,
    textTheme: const TextTheme(
      displaySmall: TextStyle(fontSize: ZmType.display, fontWeight: FontWeight.w800, height: 1.25, color: ZmColors.text),
      titleMedium: TextStyle(fontSize: ZmType.title, fontWeight: FontWeight.w700, height: 1.3, color: ZmColors.text),
      bodyLarge: TextStyle(fontSize: ZmType.body, height: 1.45, color: ZmColors.text),
      bodyMedium: TextStyle(fontSize: ZmType.body, height: 1.45, color: ZmColors.text),
      bodySmall: TextStyle(fontSize: ZmType.meta, height: 1.4, color: ZmColors.muted),
      labelLarge: TextStyle(fontSize: ZmType.meta, fontWeight: FontWeight.w600, color: ZmColors.text),
      labelSmall: TextStyle(fontSize: ZmType.micro, letterSpacing: 1.2, color: ZmColors.label),
    ),
    appBarTheme: const AppBarTheme(
      backgroundColor: Colors.transparent,
      foregroundColor: ZmColors.text,
      surfaceTintColor: Colors.transparent,
      elevation: 0,
      scrolledUnderElevation: 0,
    ),
    cardTheme: CardThemeData(
      color: ZmColors.surface,
      elevation: 0,
      surfaceTintColor: Colors.transparent,
      shadowColor: Colors.black,
      shape: RoundedRectangleBorder(
        borderRadius: BorderRadius.circular(18),
        side: const BorderSide(color: ZmColors.hairline),
      ),
    ),
    dividerTheme: const DividerThemeData(color: ZmColors.hairline, thickness: 1),
    progressIndicatorTheme: const ProgressIndicatorThemeData(color: ZmColors.brand),
    snackBarTheme: const SnackBarThemeData(
      backgroundColor: ZmColors.surfaceHi,
      contentTextStyle: TextStyle(color: ZmColors.text, fontSize: ZmType.body),
      actionTextColor: ZmColors.brandSoft,
      behavior: SnackBarBehavior.floating,
    ),
    inputDecorationTheme: const InputDecorationTheme(
      filled: true,
      fillColor: ZmColors.base,
      hintStyle: TextStyle(color: ZmColors.hint, fontSize: ZmType.body),
    ),
  );
}

/// The space backdrop: the blue halo and the red-violet atmosphere falling off
/// from the top corners, over the base colour. Wrapped around every route by
/// MaterialApp.builder, so it paints behind the UI and never affects layout.
Widget zmBackdrop(BuildContext context, Widget? child) => Stack(
  children: [
    const Positioned.fill(child: DecoratedBox(decoration: BoxDecoration(color: ZmColors.base))),
    const Positioned.fill(
      child: DecoratedBox(
        decoration: BoxDecoration(
          gradient: RadialGradient(
            center: Alignment(-0.8, -0.95),
            radius: 1.15,
            colors: [Color(0x1F4C86F7), Color(0x0004060D)],
            stops: [0, 0.8],
          ),
        ),
      ),
    ),
    const Positioned.fill(
      child: DecoratedBox(
        decoration: BoxDecoration(
          gradient: RadialGradient(
            center: Alignment(0.85, -0.9),
            radius: 1.2,
            colors: [Color(0x33922C54), Color(0x0004060D)],
            stops: [0, 0.85],
          ),
        ),
      ),
    ),
    child ?? const SizedBox.shrink(),
  ],
);
