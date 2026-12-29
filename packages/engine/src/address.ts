// What tells one page of a site from another. The part after the # only counts when an app keeps its
// routes there, like #/settings. Otherwise it is a place on the same page, and so is an empty route.
export function addressOf(url: string): string {
  const [page = "", place = ""] = url.split(/#(.*)/s);
  return /^!?\/./.test(place) ? url : page;
}
