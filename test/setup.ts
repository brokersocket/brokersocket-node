// No test talks to Brokersocket: a fetch to one of its hosts fails the test instead.

function refuseRealHosts(url: string | URL): void {
  const host = new URL(url).hostname;
  if (host === "brokersocket.com" || host.endsWith(".brokersocket.com")) {
    throw new Error(`A test tried to reach ${host}: tests must use mocks and local servers only`);
  }
}

const realFetch = globalThis.fetch;
globalThis.fetch = async (input: string | URL | Request, init?: RequestInit) => {
  refuseRealHosts(input instanceof Request ? input.url : input);
  return realFetch(input, init);
};
