/**
 * `google.maps.Settings`: what a page tells about itself for its bill. We have no bills, but a
 * loader that sets something here must be able to.
 */
export class Settings extends EventTarget {
  private static only: Settings | undefined;
  static getInstance(): Settings {
    Settings.only ??= new Settings();
    return Settings.only;
  }
  fetchAppCheckToken: () => Promise<{ token: string }> = async () => ({ token: "" });
  experienceIds: Iterable<string> = [];
  contentTokens: Iterable<string> = [];
  addContentTokens(tokens: Iterable<string> | null | undefined) {
    this.contentTokens = [...this.contentTokens, ...(tokens ?? [])];
  }
}
