/**
 * Creates the bucket for photos in Floci, and lets everybody read it. Safe to
 * run again. Only for this computer: Floci doesn't check who asks, so these
 * requests aren't signed, and real AWS refuses them.
 */
const { S3_ENDPOINT, S3_REGION, S3_BUCKET } = process.env;
if (!S3_ENDPOINT || !S3_REGION || !S3_BUCKET) {
  throw new Error('Set S3_ENDPOINT, S3_REGION and S3_BUCKET in .env');
}
const XMLNS = 'xmlns="http://s3.amazonaws.com/doc/2006-03-01/"';
const bucket = `${S3_ENDPOINT}/${S3_BUCKET}`;

const send = async (url: string, method: string, body?: string) => {
  const response = await fetch(url, { method, body });
  if (response.ok) return;
  throw new Error(
    `${method} ${url}: ${response.status} ${await response.text()}`,
  );
};

const { status } = await fetch(bucket, { method: 'HEAD' });
if (status === 404) {
  await send(
    bucket,
    'PUT',
    `<CreateBucketConfiguration ${XMLNS}><LocationConstraint>${S3_REGION}</LocationConstraint></CreateBucketConfiguration>`,
  );
}
// A new bucket refuses to become public. That's right for most buckets, but
// anybody may see these photos.
await send(
  `${bucket}?publicAccessBlock`,
  'PUT',
  `<PublicAccessBlockConfiguration ${XMLNS}><BlockPublicAcls>true</BlockPublicAcls><IgnorePublicAcls>true</IgnorePublicAcls><BlockPublicPolicy>false</BlockPublicPolicy><RestrictPublicBuckets>false</RestrictPublicBuckets></PublicAccessBlockConfiguration>`,
);
// Reading one photo, for everybody. Not listing them, and not writing.
await send(
  `${bucket}?policy`,
  'PUT',
  JSON.stringify({
    Version: '2012-10-17',
    Statement: [
      {
        Effect: 'Allow',
        Principal: '*',
        Action: 's3:GetObject',
        Resource: `arn:aws:s3:::${S3_BUCKET}/*`,
      },
    ],
  }),
);
console.log(`The bucket ${S3_BUCKET} is ready.`);
