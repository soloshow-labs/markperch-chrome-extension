import dns from "node:dns";
import { BlockList, isIP } from "node:net";
import { Agent, fetch } from "undici";

const nonPublic = new BlockList();
// Private, loopback, link-local, special-use, documentation and multicast space.
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
])
  nonPublic.addSubnet(address, prefix, "ipv4");
const unicastV6 = new BlockList();
unicastV6.addSubnet("2000::", 3, "ipv6");
for (const [address, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3ffe::", 16],
  ["3fff::", 20],
])
  nonPublic.addSubnet(address, prefix, "ipv6");

function isPublicAddress(address) {
  switch (isIP(address)) {
    case 4:
      return !nonPublic.check(address, "ipv4");
    case 6:
      return (
        unicastV6.check(address, "ipv6") && !nonPublic.check(address, "ipv6")
      );
    default:
      return false;
  }
}

// The socket connects using these exact addresses. TLS still verifies the original hostname.
export function lookupPublicAddress(hostname, options, callback) {
  dns.lookup(hostname, { ...options, all: true }, (error, records) => {
    if (error) return callback(error);
    const usable = records.filter(({ address }) => isPublicAddress(address));
    if (!usable.length)
      return callback(new Error("No public destination address"));
    if (options.all) return callback(null, usable);
    return callback(null, usable[0].address, usable[0].family);
  });
}

const dispatcher = new Agent({ connect: { lookup: lookupPublicAddress } });
export function fetchPublicPage(url, init) {
  // Node skips lookup for literal IPs.
  const hostname = new URL(url).hostname.replace(/^\[|\]$/g, "");
  if (isIP(hostname) && !isPublicAddress(hostname))
    throw new Error("No public destination address");
  return fetch(url, { ...init, redirect: "manual", dispatcher });
}
