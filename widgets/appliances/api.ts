/**
 * 0.4.7: the data of the widget "Grootverbruikers", from the app (app.ts
 * widgetData). Reads only. 0.4.27: in the language of the page.
 */
module.exports = {
  async getData({
    homey,
    query,
  }: {
    homey: { app: unknown };
    query?: { lang?: unknown };
  }): Promise<unknown> {
    const app = homey.app as {
      widgetData?: (kind: string, lang?: unknown) => Promise<unknown>;
    };
    return app.widgetData ? app.widgetData('appliances', query?.lang) : null;
  },
};
