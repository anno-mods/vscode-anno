
export enum GameVersion {
  Auto = 0,
  Anno5 = 5,
  Anno7 = 7,
  Anno8 = 8
}

export function gameVersionName(version: GameVersion) {
  if (version === GameVersion.Anno5) {
    return "Anno 2070";
  } else if (version === GameVersion.Anno7) {
    return "Anno 1800";
  } else if (version === GameVersion.Anno8) {
    return "Anno 117";
  } else {
    return "Anno";
  }
}

export function gameSettingsId(version: GameVersion): '2070' | '1800' | '117' {
  return version === GameVersion.Anno5 ? '2070' : version === GameVersion.Anno8 ? '117' : '1800';
}
